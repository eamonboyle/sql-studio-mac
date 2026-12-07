/**
 * QueryExecutionService: maps query tabs to QuerySessions and runs executions on them. Independent
 * of Electron (events go to an EventSink) so integration tests drive it with a real
 * ConnectionManager and a fake sink. See ../README.md and docs/decisions/0008-tab-session-context.md.
 */
import { IpcError } from '@shared/ipc/errors';
import { splitBatches } from '@shared/sql/batches';
import type { QuerySessionInfo } from '../contracts';
import { systemMessage } from './messages';
import {
  Execution,
  QuerySession,
  type EventSink,
  type ExecuteInput,
  type ExecutionSummary,
  type QueryConnectionSource,
  type QueryLogger,
} from './session';
import {
  DEFAULT_GLOBAL_MEMORY_BUDGET_BYTES,
  SharedMemoryBudget,
  type StoredResult,
  type StreamOptions,
} from './stream';

export interface QueryExecutionServiceDeps {
  connections: QueryConnectionSource;
  log: QueryLogger;
  /** program_name for query sessions (default 'SQL Studio - Query'). */
  appName?: string;
  /** Test hooks: flush interval, batch sizes, memory budget... */
  streamOptions?: Partial<StreamOptions>;
  /** Stored rows across all tabs' latest executions (default 1 GiB). */
  globalMemoryBudgetBytes?: number;
  /** PRINT/info/row-count messages kept per execution (default MESSAGE_LIMIT). */
  messageLimit?: number;
}

/** Rows kept in main for the latest execution of a tab (consumed by exports). */
export interface ExecutionResultSet {
  columns: StoredResult['columns'];
  rows: StoredResult['rows'];
  received: number;
  truncated: boolean;
  done: boolean;
}

function busy(): IpcError {
  return new IpcError({
    code: 'busy',
    kind: 'validation',
    message: 'A query is already running in this tab. Cancel it or wait for it to finish.',
  });
}

/** `count` null = unknown (@@TRANCOUNT couldn't be read): treated like an open transaction. */
function openTransactionError(count: number | null): IpcError {
  const has =
    count === null
      ? 'may have an open transaction (@@TRANCOUNT could not be read)'
      : `has ${count} open transaction${count === 1 ? '' : 's'}`;
  return new IpcError({
    code: 'open_transaction',
    kind: 'validation',
    message:
      `This tab's session ${has}. Changing the connection closes ` +
      'the session, and SQL Server rolls back uncommitted work. Commit or roll back first, or confirm to continue.',
  });
}

function closedText(name: string, openTransactions: number | null, reason: 'disconnect' | 'switch'): string {
  const why = reason === 'disconnect' ? `Disconnected from ${name}.` : 'Changed connection.';
  const tran =
    openTransactions === null
      ? ' The server rolled back any open transaction (not committed).'
      : openTransactions > 0
        ? ` ${openTransactions} open transaction${openTransactions === 1 ? ' was' : 's were'} rolled back by the server (not committed).`
        : '';
  return `${why} The session was closed; its temporary tables and SET options are gone.${tran}`;
}

/** How long a disconnect waits for a running query to acknowledge its cancel before closing the session. */
const DISCONNECT_CANCEL_GRACE_MS = 2_000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref?.());
}

/** Metadata of a finished execution (never rows). */
export interface ExecutionFinishedInfo {
  tabId: string;
  executionId: string;
  profileId: string;
  database?: string;
  sql: string;
  startedAt: number;
  durationMs: number;
  status: ExecutionSummary['status'];
  rowsAffected?: number;
}

export class QueryExecutionService {
  private readonly finishedListeners = new Set<(info: ExecutionFinishedInfo) => void>();
  private readonly sessions = new Map<string, QuerySession>();
  private readonly results = new Map<string, Execution>();
  private readonly disconnectSubscriptions = new Map<string, () => void>();
  /** Per-tab queue: execute/setContext/closeSession run one at a time, in call order. */
  private readonly tabQueues = new Map<string, Promise<unknown>>();
  private readonly memory: SharedMemoryBudget;

  constructor(private readonly deps: QueryExecutionServiceDeps) {
    this.memory = new SharedMemoryBudget(deps.globalMemoryBudgetBytes ?? DEFAULT_GLOBAL_MEMORY_BUDGET_BYTES);
  }

  /** Bytes of stored rows held across all tabs (tests, diagnostics). */
  get storedBytes(): number {
    return this.memory.usedBytes;
  }

  /** Drops the tab's stored rows (and gives their bytes back to the shared budget). */
  private dropResults(tabId: string): void {
    this.results.get(tabId)?.stream.releaseStorage();
    this.results.delete(tabId);
  }

  private sessionDeps() {
    return { connections: this.deps.connections, log: this.deps.log, appName: this.deps.appName };
  }

  private watchProfile(profileId: string): void {
    if (this.disconnectSubscriptions.has(profileId)) return;
    const off = this.deps.connections.onDisconnect(profileId, () => this.handleDisconnect(profileId));
    this.disconnectSubscriptions.set(profileId, off);
  }

  private profileName(profileId: string): string {
    return this.deps.connections.getProfile(profileId)?.name ?? 'the server';
  }

  private requireProfile(profileId: string): void {
    if (!this.deps.connections.getProfile(profileId)) {
      throw new IpcError({
        code: 'not_found',
        kind: 'validation',
        message: `Connection profile ${profileId} doesn't exist.`,
      });
    }
  }

  /**
   * Runs `task` after the tab's earlier session operations. A Run pressed while a database switch
   * (`USE`) is still in flight waits for it instead of overlapping it on the same connection.
   */
  private serialize<T>(tabId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tabQueues.get(tabId) ?? Promise.resolve();
    const result = previous.then(task);
    const tail = result.catch(() => undefined);
    this.tabQueues.set(tabId, tail);
    void tail.then(() => {
      if (this.tabQueues.get(tabId) === tail) this.tabQueues.delete(tabId);
    });
    return result;
  }

  /**
   * Starts an execution and returns its id immediately (after any pending context change of the tab);
   * events stream to `sink`. Throws IpcError: busy, not_found, not_connected, open_transaction (profile switch).
   */
  execute(input: ExecuteInput, sink: EventSink): Promise<{ executionId: string }> {
    return this.serialize(input.tabId, () => this.startExecution(input, sink));
  }

  private async startExecution(input: ExecuteInput, sink: EventSink): Promise<{ executionId: string }> {
    let session = this.sessions.get(input.tabId);
    if (session?.running) throw busy();
    this.requireProfile(input.profileId);
    if (!this.deps.connections.isConnected(input.profileId)) {
      throw new IpcError({
        code: 'not_connected',
        kind: 'connection',
        message: `${this.profileName(input.profileId)} is not connected. Connect it in the explorer, then run the query again.`,
      });
    }
    if (session && session.profileId !== input.profileId) {
      if (session.isOpen && session.transactionCount !== 0) throw openTransactionError(session.transactionCount);
      await session.close();
      this.sessions.delete(input.tabId);
      session = undefined;
    }
    if (!session) {
      session = new QuerySession(input.tabId, input.profileId, input.database, this.sessionDeps());
      this.sessions.set(input.tabId, session);
    }
    if (session.running) throw busy();
    this.watchProfile(input.profileId);

    // Only the latest execution per tab keeps rows in main.
    this.dropResults(input.tabId);
    const execution = new Execution(
      session,
      input,
      sink,
      this.sessionDeps(),
      { ...this.deps.streamOptions, sharedBudget: this.memory },
      this.deps.messageLimit,
    );
    session.running = execution;
    session.sink = sink;
    session.lastExecutionId = execution.id;
    this.results.set(input.tabId, execution);

    const split = splitBatches(input.sql);
    const batches = 'error' in split ? split.error : split.batches;
    this.deps.log.info('query.execution_start', {
      tabId: input.tabId,
      executionId: execution.id,
      batches: 'error' in split ? 0 : split.batches.length,
    });
    void execution.run(batches);
    void execution.done.then((s) => {
      this.logDone(input.tabId, execution.id, s);
      this.notifyFinished({
        tabId: input.tabId,
        executionId: execution.id,
        profileId: input.profileId,
        database: input.database ?? session.database,
        sql: input.sql,
        startedAt: execution.startedAt,
        durationMs: s.durationMs,
        status: s.status,
        ...(s.rowsAffected !== undefined ? { rowsAffected: s.rowsAffected } : {}),
      });
    });
    return { executionId: execution.id };
  }

  /** Subscribes to finished executions. Listener errors are swallowed. Returns an unsubscribe function. */
  onFinished(listener: (info: ExecutionFinishedInfo) => void): () => void {
    this.finishedListeners.add(listener);
    return () => this.finishedListeners.delete(listener);
  }

  private notifyFinished(info: ExecutionFinishedInfo): void {
    for (const listener of this.finishedListeners) {
      try {
        listener(info);
      } catch {
        // a listener must never affect query execution
      }
    }
  }

  private logDone(tabId: string, executionId: string, s: ExecutionSummary): void {
    this.deps.log.info('query.execution_done', {
      tabId,
      executionId,
      status: s.status,
      ms: s.durationMs,
      resultSets: s.resultSets,
      rows: s.rowsReceived,
      rowsEvents: s.rowsEvents,
    });
  }

  /** Cancels only if `executionId` is the tab's current execution; resolves once the session is reusable. */
  async cancel(tabId: string, executionId: string): Promise<void> {
    const running = this.sessions.get(tabId)?.running;
    if (!running || running.id !== executionId) return;
    running.cancel();
    await running.done;
  }

  /**
   * Cancels the running execution of each tab in `tabIds` (e.g. their window reloaded: nothing can show or
   * cancel them any more). Sessions stay open; resolves when the cancels completed.
   */
  async cancelTabs(tabIds: Iterable<string>): Promise<void> {
    await Promise.all(
      [...tabIds].map((tabId) => {
        const running = this.sessions.get(tabId)?.running;
        return running ? this.cancel(tabId, running.id) : undefined;
      }),
    );
  }

  ack(tabId: string, executionId: string, seq: number): void {
    const running = this.sessions.get(tabId)?.running;
    if (running && running.id === executionId) running.ack(seq);
  }

  /** Resolves when the tab has no running execution (tests, shutdown). */
  async whenIdle(tabId: string): Promise<ExecutionSummary | undefined> {
    const running = this.sessions.get(tabId)?.running;
    return running ? running.done : undefined;
  }

  session(tabId: string): QuerySessionInfo {
    return this.sessions.get(tabId)?.info() ?? { connected: false, transactionCount: 0 };
  }

  /**
   * Closes the tab's session. With open (or unknown: null) transactions and !force -> { closed: false }.
   * A running query is cancelled first (and @@TRANCOUNT re-read). Closing never commits.
   */
  closeSession(tabId: string, force: boolean): Promise<{ closed: boolean; openTransactionCount: number | null }> {
    return this.serialize(tabId, () => this.closeSessionNow(tabId, force));
  }

  private async closeSessionNow(
    tabId: string,
    force: boolean,
  ): Promise<{ closed: boolean; openTransactionCount: number | null }> {
    const session = this.sessions.get(tabId);
    if (!session) {
      this.dropResults(tabId);
      return { closed: true, openTransactionCount: 0 };
    }
    const running = session.running;
    if (running) {
      running.cancel();
      await running.done;
    }
    const open = session.isOpen ? session.transactionCount : 0;
    if (open !== 0 && !force) return { closed: false, openTransactionCount: open };
    await session.close();
    this.sessions.delete(tabId);
    this.dropResults(tabId);
    this.deps.log.info('query.session_closed', { tabId, openTransactions: open });
    return { closed: true, openTransactionCount: open };
  }

  /** See querySetContext in ../contracts.ts and ADR 0008. Queued behind/ahead of the tab's executions. */
  setContext(tabId: string, profileId: string, database?: string, force = false): Promise<QuerySessionInfo> {
    return this.serialize(tabId, () => this.applyContext(tabId, profileId, database, force));
  }

  private async applyContext(
    tabId: string,
    profileId: string,
    database: string | undefined,
    force: boolean,
  ): Promise<QuerySessionInfo> {
    this.requireProfile(profileId);
    let session = this.sessions.get(tabId);
    if (session?.running) throw busy();
    if (!session) {
      session = new QuerySession(tabId, profileId, database, this.sessionDeps());
      this.sessions.set(tabId, session);
      return session.info();
    }
    if (session.profileId === profileId) {
      if (database && database !== session.database) {
        if (session.isOpen) {
          try {
            await session.use(database);
          } catch (err) {
            const e = err as { message?: string; number?: number; state?: number; class?: number };
            throw new IpcError({
              code: 'sql_error',
              kind: 'sql',
              message: `Can't use database '${database}': ${e?.message ?? 'the server refused the change.'}`,
              ...(typeof e?.number === 'number' ? { number: e.number } : {}),
            });
          }
          session.emitContext(true);
        } else {
          session.database = database;
        }
      }
      return session.info();
    }
    // Different profile: the session can't follow; close it (never commits).
    const open = session.isOpen ? session.transactionCount : 0;
    if (open !== 0 && !force) throw openTransactionError(open);
    const wasOpen = session.isOpen;
    const oldName = this.profileName(session.profileId);
    await session.close();
    if (wasOpen) {
      session.notify(systemMessage(closedText(oldName, open, 'switch')));
      session.emitContext(false);
    }
    session.profileId = profileId;
    session.database = database;
    session.lost = false;
    return session.info();
  }

  private async handleDisconnect(profileId: string): Promise<void> {
    const affected = [...this.sessions.values()].filter((s) => s.profileId === profileId);
    const name = this.profileName(profileId);
    await Promise.all(
      affected.map(async (session) => {
        const running = session.running;
        if (running) {
          // Let the cancel complete (it re-reads @@TRANCOUNT) so the message reports what is rolled back.
          running.cancel();
          await Promise.race([running.done, delay(DISCONNECT_CANCEL_GRACE_MS)]);
        }
        const settled = !running || session.running !== running;
        const wasOpen = session.isOpen;
        const open = !wasOpen ? 0 : settled ? session.transactionCount : null;
        await session.close();
        if (running) await running.done;
        if (wasOpen) {
          session.notify(systemMessage(closedText(name, open, 'disconnect')));
          session.emitContext(false);
        }
        session.lost = false;
      }),
    );
    if (affected.length > 0)
      this.deps.log.info('query.sessions_disconnected', { profileId, sessions: affected.length });
  }

  /** Stored rows of the tab's latest execution, or undefined if `executionId` is not the latest. */
  getExecutionResults(tabId: string, executionId: string): ExecutionResultSet[] | undefined {
    const execution = this.results.get(tabId);
    if (!execution || execution.id !== executionId) return undefined;
    return execution.results.map((r) => ({
      columns: r.columns,
      rows: r.rows,
      received: r.received,
      truncated: r.truncated,
      done: r.done,
    }));
  }

  async closeAll(): Promise<void> {
    await Promise.allSettled([...this.sessions.keys()].map((tabId) => this.closeSession(tabId, true)));
    for (const off of this.disconnectSubscriptions.values()) off();
    this.disconnectSubscriptions.clear();
  }
}
