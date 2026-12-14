/**
 * QuerySession: one dedicated tedious connection per query tab (lazily opened, retained across
 * executions so temp tables, SET options, USE and open transactions persist), plus Execution: one
 * run of user SQL on that session (GO batches, streaming, messages, cancellation).
 *
 * Never auto-retries user SQL. A lost connection is reported and only reopened by the NEXT
 * user-initiated execution. Never logs SQL text or values.
 */
import { randomUUID } from 'node:crypto';
import type { Request, Connection } from 'tedious';
import { createRequest } from '@features/connections/main/tds';
import { IpcError } from '@shared/ipc/errors';
import type { SqlBatch } from '@shared/sql/batches';
import type { AppError } from '@shared/types';
import {
  formatColumnType,
  type ExecutionEvent,
  type ExecutionStatus,
  type QueryMessage,
  type QuerySessionInfo,
} from '../contracts';
import type { TediousColumnMetadata } from './convert';
import {
  SESSION_LOST_TEXT,
  cancelledText,
  completionMessage,
  isHiddenInfo,
  rowCountMessage,
  serverMessage,
  systemMessage,
  type ServerMessageToken,
} from './messages';
import {
  DEFAULT_FLUSH_INTERVAL_MS,
  ResultStream,
  type EventBody,
  type StreamOptions,
  type StoredResult,
} from './stream';

export type EventSink = (event: ExecutionEvent) => void;

export interface QueryLogger {
  info(event: string, meta?: Record<string, unknown>): void;
  warn(event: string, meta?: Record<string, unknown>): void;
  error(event: string, meta?: Record<string, unknown>): void;
}

/** What query-execution needs from the ConnectionManager (structurally satisfied by it). */
export interface QueryConnectionSource {
  getProfile(profileId: string): { id: string; name: string; queryTimeoutMs?: number } | undefined;
  isConnected(profileId: string): boolean;
  openConnection(
    profileId: string,
    options: { purpose: 'query'; database?: string; appName?: string },
  ): Promise<Connection>;
  onDisconnect(profileId: string, listener: () => void | Promise<void>): () => void;
}

export const QUERY_APP_NAME = 'SQL Studio - Query';
const PROBE_TIMEOUT_MS = 10_000;
/** PRINT/info/row-count messages kept per execution; errors and system lines are never capped. */
export const MESSAGE_LIMIT = 10_000;
const MESSAGE_BATCH = 500;
const CAPPED_KINDS = new Set<QueryMessage['kind']>(['print', 'info', 'rowcount']);
const CLOSE_GRACE_MS = 2_000;

// EINVALIDSTATE is not here: it means a request was issued while another was in flight on a healthy connection.
const LOST_CODES = new Set(['ESOCKET', 'ECLOSE', 'ECONNCLOSED', 'ECONNRESET']);
/** TDS DONE token curCmd of SELECT (the patched driver passes curCmd to done events; ADR 0009). */
const CUR_CMD_SELECT = 0xc1;

export function quoteName(name: string): string {
  return `[${name.replace(/]/g, ']]')}]`;
}

function codeOf(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

function toAppError(err: unknown, fallback: string): AppError {
  if (err instanceof IpcError) return err.toAppError();
  return { code: 'internal', kind: 'internal', message: fallback };
}

interface ProbeResult {
  spid: number;
  database: string;
  transactionCount: number;
}

function probe(connection: Connection): Promise<ProbeResult> {
  return new Promise((resolve, reject) => {
    let result: ProbeResult | undefined;
    const request = createRequest('SELECT @@SPID, DB_NAME(), @@TRANCOUNT', (err) => {
      if (err) reject(err);
      else if (result) resolve(result);
      else reject(new Error('probe returned no row'));
    });
    request.setTimeout(PROBE_TIMEOUT_MS);
    request.on('row', (cols: Array<{ value: unknown }>) => {
      result = {
        spid: Number(cols[0]?.value),
        database: String(cols[1]?.value ?? ''),
        transactionCount: Number(cols[2]?.value ?? 0),
      };
    });
    connection.execSqlBatch(request);
  });
}

/** Runs a session-level batch we author (USE) and rejects with the server's error. */
function execSessionBatch(connection: Connection, sql: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = createRequest(sql, (err) => (err ? reject(err) : resolve()));
    request.setTimeout(PROBE_TIMEOUT_MS);
    connection.execSqlBatch(request);
  });
}

function closeConnection(connection: Connection): Promise<void> {
  if (connection.closed) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, CLOSE_GRACE_MS);
    connection.once('end', () => {
      clearTimeout(timer);
      resolve();
    });
    connection.close();
  });
}

function sqlErrorFromServer(err: unknown): AppError {
  const e = err as { message?: string; number?: number; state?: number; class?: number; errors?: unknown[] };
  const first = (Array.isArray(e?.errors) ? e.errors[0] : e) as typeof e | undefined;
  return {
    code: 'sql_error',
    kind: 'sql',
    message: first?.message ?? 'The server returned an error.',
    ...(typeof first?.number === 'number' ? { number: first.number } : {}),
    ...(typeof first?.state === 'number' ? { state: first.state } : {}),
    ...(typeof first?.class === 'number' ? { severity: first.class } : {}),
  };
}

// ---- session ------------------------------------------------------------------------------------

export interface SessionDeps {
  connections: QueryConnectionSource;
  log: QueryLogger;
  appName?: string;
}

export class QuerySession {
  profileId: string;
  /** Actual database of the open session, or the desired one before it opens. */
  database: string | undefined;
  /** @@TRANCOUNT after the last execution; null = unknown (the probe returned no row, e.g. SET NOEXEC ON). */
  transactionCount: number | null = 0;
  spid: number | undefined;
  connection: Connection | undefined;
  /** The previous connection dropped; the next execution opens a new session and says so. */
  lost = false;
  running: Execution | undefined;
  sink: EventSink | undefined;
  lastExecutionId: string | undefined;
  private closing = false;

  constructor(
    readonly tabId: string,
    profileId: string,
    database: string | undefined,
    private readonly deps: SessionDeps,
  ) {
    this.profileId = profileId;
    this.database = database;
  }

  get isOpen(): boolean {
    return this.connection !== undefined && !this.connection.closed;
  }

  /** True while/after close() was called deliberately (until the next open). */
  get closedDeliberately(): boolean {
    return this.closing;
  }

  info(): QuerySessionInfo {
    return {
      connected: this.isOpen,
      profileId: this.profileId,
      ...(this.database ? { database: this.database } : {}),
      transactionCount: this.isOpen ? this.transactionCount : 0,
      ...(this.isOpen && this.spid !== undefined ? { spid: this.spid } : {}),
    };
  }

  /**
   * Opens the dedicated connection (lazy). Throws IpcError (not_connected, mapped connection errors).
   * Resolves false (and closes the new connection) when `abandoned()` became true meanwhile, e.g. the
   * execution was cancelled while logging in; the session is only adopted once it is fully initialised.
   */
  async open(database: string | undefined, abandoned: () => boolean = () => false): Promise<boolean> {
    const connection = await this.deps.connections.openConnection(this.profileId, {
      purpose: 'query',
      database,
      appName: this.deps.appName ?? QUERY_APP_NAME,
    });
    if (abandoned()) {
      await closeConnection(connection);
      return false;
    }
    connection.on('databaseChange', (name: string) => {
      if (this.connection === connection) this.database = name;
    });
    connection.on('infoMessage', (token: ServerMessageToken) => {
      if (this.connection === connection) this.running?.onServerMessage(token, false);
    });
    connection.on('errorMessage', (token: ServerMessageToken) => {
      if (this.connection === connection) this.running?.onServerMessage(token, true);
    });
    connection.on('error', (err: Error) => {
      this.deps.log.warn('query.session_socket_error', { tabId: this.tabId, code: codeOf(err) });
    });
    connection.on('end', () => {
      if (this.connection === connection) this.handleLost();
    });
    let p: ProbeResult;
    try {
      p = await probe(connection);
    } catch (err) {
      this.deps.log.warn('query.session_probe_failed', { tabId: this.tabId, code: codeOf(err) });
      await closeConnection(connection);
      throw new IpcError({
        code: 'connection_failed',
        kind: 'connection',
        message: "The query session couldn't be initialised. Try again.",
      });
    }
    if (abandoned()) {
      await closeConnection(connection);
      return false;
    }
    this.closing = false;
    this.connection = connection;
    this.spid = p.spid;
    this.database = p.database;
    this.transactionCount = p.transactionCount;
    this.lost = false;
    return true;
  }

  /** Refreshes @@TRANCOUNT / DB_NAME() after an execution (not run on a broken session). */
  async refresh(): Promise<void> {
    if (!this.connection || !this.isOpen) return;
    try {
      const p = await probe(this.connection);
      this.database = p.database;
      this.transactionCount = p.transactionCount;
    } catch (err) {
      // E.g. SET NOEXEC/FMTONLY/PARSEONLY: the SELECT returns no row. The count is unknown, not unchanged.
      this.transactionCount = null;
      throw err;
    }
  }

  async use(database: string): Promise<void> {
    if (!this.connection) return;
    await execSessionBatch(this.connection, `USE ${quoteName(database)}`);
    this.database = database;
  }

  /** Marks the session lost (unexpected 'end'); idempotent. */
  handleLost(): void {
    if (this.closing || !this.connection) return;
    const connection = this.connection;
    this.connection = undefined;
    this.spid = undefined;
    this.lost = true;
    const hadTransactions = this.transactionCount;
    this.transactionCount = 0;
    this.deps.log.warn('query.session_lost', { tabId: this.tabId, openTransactions: hadTransactions });
    this.notify(systemMessage(SESSION_LOST_TEXT));
    this.emitContext(false);
    if (!connection.closed) connection.close();
  }

  /** Message for the tab's latest execution (session-level notices, e.g. loss or disconnect). */
  notify(message: QueryMessage): void {
    if (!this.sink || !this.lastExecutionId) return;
    if (this.running) {
      this.running.message(message);
      return;
    }
    this.sink({ tabId: this.tabId, executionId: this.lastExecutionId, type: 'messages', messages: [message] });
  }

  emitContext(connected: boolean): void {
    if (!this.sink || !this.lastExecutionId) return;
    this.sink({
      tabId: this.tabId,
      executionId: this.lastExecutionId,
      type: 'context',
      profileId: this.profileId,
      database: this.database ?? '',
      transactionCount: connected ? this.transactionCount : 0,
      connected,
    });
  }

  /** Closes without COMMIT: SQL Server rolls back any open transaction. */
  async close(): Promise<void> {
    const connection = this.connection;
    this.closing = true;
    this.connection = undefined;
    this.spid = undefined;
    this.transactionCount = 0;
    if (connection) await closeConnection(connection);
  }
}

// ---- execution ----------------------------------------------------------------------------------

export interface ExecuteInput {
  tabId: string;
  profileId: string;
  database?: string;
  sql: string;
  selection?: { startLine: number; startColumn: number };
  previewLimit: number;
}

type BatchOutcome = 'ok' | 'sql' | 'cancelled' | 'timeout' | 'lost' | 'internal';

export interface ExecutionSummary {
  status: 'completed' | 'failed' | 'cancelled';
  durationMs: number;
  resultSets: number;
  rowsReceived: number;
  rowsEvents: number;
  /** Sum of DML counts (see done.rowsAffected); undefined when no statement reported one. */
  rowsAffected?: number;
}

export class Execution {
  readonly id = randomUUID();
  readonly stream: ResultStream;
  readonly startedAt = Date.now();
  status: ExecutionStatus = 'idle';
  private cancelRequested = false;
  private readonly cancelSignal: Promise<'cancelled'>;
  private resolveCancel!: (v: 'cancelled') => void;
  /** Errors raised by our own pre-step USE, reported once with context instead of as user-SQL errors. */
  private sessionStepErrors: ServerMessageToken[] | undefined;
  private request: Request | undefined;
  private batchIndex = 0;
  private batchStartLine = 1;
  private readonly selectionStartLine: number;
  private errors: QueryMessage[] = [];
  private fatal: AppError | undefined;
  private rowsAffected = 0;
  private hasRowsAffected = false;
  private producedOutput = false;
  private fatalSeverity = false;
  private finished = false;
  /** Messages not yet sent; flushed before any other event so server order is kept. */
  private pendingMessages: QueryMessage[] = [];
  private messageTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly flushIntervalMs: number;
  private readonly messageLimit: number;
  private cappedShown = 0;
  private cappedDropped = 0;
  readonly done: Promise<ExecutionSummary>;
  private resolveDone!: (s: ExecutionSummary) => void;

  constructor(
    private readonly session: QuerySession,
    private readonly input: ExecuteInput,
    private readonly sink: EventSink,
    private readonly deps: SessionDeps,
    streamOptions: Partial<StreamOptions> = {},
    messageLimit = MESSAGE_LIMIT,
  ) {
    this.flushIntervalMs = streamOptions.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
    this.messageLimit = messageLimit;
    this.selectionStartLine = input.selection?.startLine ?? 1;
    this.done = new Promise((resolve) => {
      this.resolveDone = resolve;
    });
    this.cancelSignal = new Promise((resolve) => {
      this.resolveCancel = resolve;
    });
    this.stream = new ResultStream({
      previewLimit: input.previewLimit,
      ...streamOptions,
      emit: (body) => this.emitRaw(body),
      onLossyColumn: (c) =>
        this.message(
          systemMessage(
            `Column ${c.ordinal + 1}${c.name ? ` "${c.name}"` : ''} (${formatColumnType(c)}) has values with more than ` +
              '15 significant digits; the driver returns them as doubles, so they are shown approximately. ' +
              'CAST the column to varchar in the query to see exact digits.',
          ),
        ),
      onBudgetExceeded: (limit) =>
        this.message(
          systemMessage(
            (limit === 'execution'
              ? "Stopped storing rows: this query's results reached the per-query memory limit. "
              : 'Stopped storing rows: results across all tabs reached the total memory limit (close result tabs or ' +
                'run queries returning fewer rows to free memory). ') +
              'The query keeps running and rows are counted, but further rows are not shown or exported.',
          ),
        ),
    });
  }

  get results(): StoredResult[] {
    return this.stream.results;
  }

  private emitRaw(body: EventBody): void {
    if (body.type !== 'messages') this.flushMessages();
    this.sink({ ...body, tabId: this.input.tabId, executionId: this.id } as ExecutionEvent);
  }

  /** Non-row events flush buffered rows first so the renderer sees everything in server order. */
  private emit(body: EventBody): void {
    if (body.type !== 'rows') this.stream.flush();
    this.emitRaw(body);
  }

  private setStatus(status: ExecutionStatus): void {
    if (this.status === status) return;
    if (this.cancelRequested && status !== 'cancelled' && status !== 'failed' && status !== 'completed') return;
    this.status = status;
    this.emit({ type: 'status', status });
  }

  /** Queues a message (batched, see 'messages' in ../contracts.ts). PRINT/info/row counts beyond the limit are counted. */
  message(message: QueryMessage): void {
    this.producedOutput = true;
    if (CAPPED_KINDS.has(message.kind)) {
      if (this.cappedShown >= this.messageLimit) {
        this.cappedDropped += 1;
        return;
      }
      this.cappedShown += 1;
    }
    // Rows received before this message go out first.
    this.stream.flush();
    this.pendingMessages.push(message);
    if (this.cappedShown === this.messageLimit && CAPPED_KINDS.has(message.kind)) {
      this.pendingMessages.push(
        systemMessage(
          `Showing the first ${this.messageLimit.toLocaleString('en-US')} PRINT, informational and row-count messages; ` +
            'further ones are counted (errors are always shown).',
        ),
      );
    }
    if (this.pendingMessages.length >= MESSAGE_BATCH) this.flushMessages();
    else this.messageTimer ??= setTimeout(() => this.flushMessages(), this.flushIntervalMs);
  }

  private flushMessages(): void {
    if (this.messageTimer !== undefined) clearTimeout(this.messageTimer);
    this.messageTimer = undefined;
    if (this.pendingMessages.length === 0) return;
    const messages = this.pendingMessages;
    this.pendingMessages = [];
    this.emitRaw({ type: 'messages', messages });
  }

  onServerMessage(token: ServerMessageToken, isError: boolean): void {
    if (this.sessionStepErrors) {
      if (isError) this.sessionStepErrors.push(token);
      return;
    }
    if (!isError && isHiddenInfo(token)) return;
    const msg = serverMessage(token, isError, {
      batchIndex: this.batchIndex,
      batchStartLine: this.batchStartLine,
      selectionStartLine: this.selectionStartLine,
    });
    if (isError) this.errors.push(msg);
    // Severity 20+ terminates the connection (e.g. 596 after KILL).
    if (isError && token.class >= 20) this.fatalSeverity = true;
    this.message(msg);
  }

  ack(seq: number): void {
    this.stream.ack(seq);
  }

  /** Requests cancellation; the run loop finishes once tedious confirmed the attention. */
  cancel(): void {
    if (this.cancelRequested || this.finished) return;
    this.setStatus('cancelling');
    this.cancelRequested = true;
    this.resolveCancel('cancelled');
    if (this.request && this.session.connection) this.session.connection.cancel();
  }

  async run(batches: SqlBatch[] | { message: string; line: number }): Promise<void> {
    let outcome: BatchOutcome = 'ok';
    try {
      if (!Array.isArray(batches)) {
        this.failValidation(batches);
      } else {
        outcome = await this.runBatches(batches);
      }
    } catch (err) {
      this.deps.log.error('query.execution_internal', { tabId: this.input.tabId, executionId: this.id, error: err });
      this.fatal = this.fatal ?? toAppError(err, 'The query failed unexpectedly. See the application log for details.');
      if (this.fatal.kind === 'internal') this.message({ ...systemMessage(this.fatal.message), kind: 'error' });
    }
    await this.finish(outcome);
  }

  private failValidation(error: { message: string; line: number }): void {
    const editorLine = this.selectionStartLine + error.line - 1;
    this.fatal = { code: 'invalid_go', kind: 'validation', message: error.message, line: editorLine };
    this.message({
      kind: 'error',
      text: `${error.message} (line ${editorLine}). Nothing was sent to the server.`,
      line: error.line,
      editorLine,
      at: new Date().toISOString(),
    });
  }

  private async runBatches(batches: SqlBatch[]): Promise<BatchOutcome> {
    const session = this.session;
    if (!session.isOpen) {
      this.setStatus('connecting');
      const wasLost = session.lost;
      // A cancel while logging in finishes the execution at once; a connection that arrives later is closed.
      const opening = session.open(this.input.database ?? session.database, () => this.cancelRequested);
      opening.catch(() => undefined);
      try {
        if ((await Promise.race([opening, this.cancelSignal])) !== true) return 'cancelled';
      } catch (err) {
        this.fatal = toAppError(err, "Couldn't open a query session.");
        this.message({ ...systemMessage(this.fatal.message), kind: 'error' });
        return 'internal';
      }
      if (wasLost) {
        this.message(
          systemMessage(
            `Opened a new session (SPID ${session.spid ?? '?'}) because the previous one was lost. ` +
              'Temporary tables, SET options and transactions from the old session did not survive.',
          ),
        );
      }
      if (this.cancelRequested) return 'cancelled';
    } else if (this.input.database && this.input.database !== session.database) {
      const database = this.input.database;
      const stepErrors: ServerMessageToken[] = [];
      this.sessionStepErrors = stepErrors;
      try {
        await session.use(database);
        this.message(systemMessage(`Changed database context to '${database}'.`));
      } catch (err) {
        // The server's error is about our USE, not the user's SQL: one message, no editor line.
        const server = sqlErrorFromServer(stepErrors[0] ?? err);
        this.fatal = { ...server, message: `Can't use database '${database}': ${server.message}` };
        this.message({
          kind: 'error',
          text: this.fatal.message,
          ...(server.number !== undefined ? { number: server.number } : {}),
          ...(server.severity !== undefined ? { severity: server.severity } : {}),
          ...(server.state !== undefined ? { state: server.state } : {}),
          at: new Date().toISOString(),
        });
        return 'sql';
      } finally {
        this.sessionStepErrors = undefined;
      }
    }

    this.setStatus('executing');
    let last: BatchOutcome = 'ok';
    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i]!;
      for (let r = 0; r < batch.repeat; r++) {
        if (this.cancelRequested) return 'cancelled';
        this.batchIndex = i;
        this.batchStartLine = batch.startLine;
        this.emit({ type: 'batch', batchIndex: i, batchCount: batches.length, startLine: batch.startLine });
        last = await this.runBatch(batch);
        if (last === 'cancelled' || last === 'timeout' || last === 'lost' || last === 'internal') return last;
        // SQL errors: like SSMS, continue with the next batch.
      }
    }
    return this.cancelRequested ? 'cancelled' : last;
  }

  private runBatch(batch: SqlBatch): Promise<BatchOutcome> {
    const connection = this.session.connection;
    if (!connection || connection.closed) {
      this.session.handleLost();
      return Promise.resolve('lost');
    }
    return new Promise<BatchOutcome>((resolve) => {
      const request = createRequest(batch.text, (err) => {
        this.stream.endResultSet();
        this.stream.attachFlowControl(undefined);
        this.request = undefined;
        resolve(this.classify(err));
      });
      request.on('columnMetadata', (columns: unknown) => {
        this.producedOutput = true;
        this.stream.beginResultSet(columns as TediousColumnMetadata[]);
      });
      request.on('row', (columns: unknown) => {
        if (this.status === 'executing') this.setStatus('receiving');
        this.stream.addRow(columns as Array<{ value: unknown }>);
      });
      const onDone = (rowCount: number | undefined, curCmd: number | undefined) => {
        const hadResult = this.stream.inResultSet;
        this.stream.endResultSet();
        if (rowCount !== undefined) {
          // Like SqlClient's RecordsAffected: every counted statement except SELECT (DML with OUTPUT and
          // SELECT INTO included). Without curCmd (unpatched driver) fall back to "no result set".
          if (curCmd !== undefined ? curCmd !== CUR_CMD_SELECT : !hadResult) {
            this.rowsAffected += rowCount;
            this.hasRowsAffected = true;
          }
          // SqlClient/SSMS skip the "bogus" SELECT-type counts without a result set (SET @x = 1, SELECT @x = ...).
          if (hadResult || curCmd !== CUR_CMD_SELECT) this.message(rowCountMessage(rowCount, this.batchIndex));
        }
      };
      request.on('done', (rowCount, _more, _rows, curCmd) => onDone(rowCount, curCmd));
      request.on('doneInProc', (rowCount, _more, _rows, curCmd) => onDone(rowCount, curCmd));
      request.on('doneProc', (rowCount, _more, _status, _rows, curCmd) => onDone(rowCount, curCmd));
      this.request = request;
      this.stream.attachFlowControl(request);
      try {
        connection.execSqlBatch(request);
      } catch (err) {
        this.request = undefined;
        this.deps.log.warn('query.exec_failed', { tabId: this.input.tabId, code: codeOf(err) });
        resolve(this.classify(err));
      }
    });
  }

  private classify(err: unknown): BatchOutcome {
    if (!err) return 'ok';
    const code = codeOf(err);
    const lostCode = LOST_CODES.has(code ?? '') || this.fatalSeverity;
    if (code === 'ECANCEL' || (this.cancelRequested && code !== 'ETIMEOUT' && !lostCode)) {
      return 'cancelled';
    }
    // We cancelled and then closed the session ourselves (disconnect, tab close): not a lost connection.
    if (this.cancelRequested && this.session.closedDeliberately) return 'cancelled';
    if (code === 'ETIMEOUT') {
      const timeoutMs = this.deps.connections.getProfile(this.input.profileId)?.queryTimeoutMs;
      const after = timeoutMs ? ` after ${Math.round(timeoutMs / 1000)} s` : '';
      this.fatal = {
        code: 'timeout',
        kind: 'sql',
        message:
          `The query timed out${after} (query timeout in the connection settings). SQL Server stopped the current ` +
          'batch; remaining batches were not run. Statements that completed are not rolled back automatically.',
      };
      this.message({ ...systemMessage(this.fatal.message), kind: 'error' });
      return 'timeout';
    }
    if (lostCode || this.session.connection?.closed || !this.session.connection) {
      this.fatal = {
        code: 'connection_lost',
        kind: 'connection',
        message: 'The connection to the server was lost while the query was running. It was not re-run.',
      };
      this.session.handleLost();
      return 'lost';
    }
    if (code === 'EREQUEST' || err instanceof AggregateError) return 'sql';
    this.deps.log.warn('query.request_failed', { tabId: this.input.tabId, code });
    this.fatal = {
      code: 'internal',
      kind: 'internal',
      message: 'The request failed unexpectedly. See the application log for details.',
    };
    this.message({ ...systemMessage(this.fatal.message), kind: 'error' });
    return 'internal';
  }

  private async finish(outcome: BatchOutcome): Promise<void> {
    this.stream.dispose();
    const session = this.session;
    if (session.isOpen) {
      try {
        await session.refresh();
      } catch (err) {
        this.deps.log.warn('query.refresh_failed', { tabId: this.input.tabId, code: codeOf(err) });
      }
    }
    if (session.isOpen) session.emitContext(true);

    const cancelled = outcome === 'cancelled';
    if (cancelled) {
      this.message(systemMessage(cancelledText(session.isOpen ? (session.transactionCount ?? undefined) : 'closed')));
    }
    const status: ExecutionSummary['status'] = cancelled
      ? 'cancelled'
      : this.fatal || this.errors.length > 0
        ? 'failed'
        : 'completed';
    if (this.cappedDropped > 0) {
      const n = this.cappedDropped;
      this.message(
        systemMessage(
          `${n.toLocaleString('en-US')} more message${n === 1 ? ' was' : 's were'} not shown (message limit).`,
        ),
      );
    }
    if (status === 'completed' && !this.producedOutput) {
      this.message(systemMessage('Commands completed successfully.'));
    }
    const finishedAt = new Date();
    const durationMs = Date.now() - this.startedAt;
    this.message(completionMessage(finishedAt, durationMs));
    const error = cancelled ? undefined : (this.fatal ?? this.summariseErrors());
    this.finished = true;
    this.status = status;
    if (session.running === this) session.running = undefined;
    this.emit({
      type: 'done',
      status,
      durationMs,
      finishedAt: finishedAt.toISOString(),
      ...(this.hasRowsAffected ? { rowsAffected: this.rowsAffected } : {}),
      ...(error ? { error } : {}),
    });
    this.resolveDone({
      status,
      durationMs,
      resultSets: this.results.length,
      rowsReceived: this.results.reduce((n, r) => n + r.received, 0),
      rowsEvents: this.stream.rowsEventCount,
      ...(this.hasRowsAffected ? { rowsAffected: this.rowsAffected } : {}),
    });
  }

  private summariseErrors(): AppError | undefined {
    const first = this.errors[0];
    if (!first) return undefined;
    const n = this.errors.length;
    return {
      code: 'sql_error',
      kind: 'sql',
      message: n === 1 ? first.text : `Completed with ${n} errors. First: ${first.text}`,
      ...(first.number !== undefined ? { number: first.number } : {}),
      ...(first.severity !== undefined ? { severity: first.severity } : {}),
      ...(first.state !== undefined ? { state: first.state } : {}),
      ...(first.editorLine !== undefined ? { line: first.editorLine } : {}),
    };
  }
}
