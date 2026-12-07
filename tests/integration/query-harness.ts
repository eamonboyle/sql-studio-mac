/**
 * Shared harness for the query-*-regressions.test.ts files: a real ConnectionManager + QueryExecutionService
 * against the test SQL Server (sqlstudio_test only), with a recording sink that acks row batches.
 */
import { randomBytes } from 'node:crypto';
import type { Connection } from 'tedious';
import { CredentialStore } from '@features/connections/main/credentials';
import { ConnectionManager } from '@features/connections/main/manager';
import { ProfileStore } from '@features/connections/main/profiles';
import { ConnectionProfilesService } from '@features/connections/main/service';
import { createFakeCipher, createMemoryStorage, silentLogger } from '@features/connections/main/testing';
import type { ConnectionProfileDraft } from '@features/connections/contracts';
import type { ExecutionEvent, QueryMessage } from '@features/query-execution/contracts';
import { QueryExecutionService, type QueryExecutionServiceDeps } from '@features/query-execution/main/service';
import type { QueryConnectionSource } from '@features/query-execution/main/session';
import { testServer } from './helpers';

export interface Harness {
  marker: string;
  manager: ConnectionManager;
  profiles: ConnectionProfilesService;
  svc: QueryExecutionService;
  events: ExecutionEvent[];
  profileId: string;
  /** Profile each query connection was opened for. */
  openedFor: Map<Connection, string>;
  addProfile(name: string): Promise<string>;
  start(
    tabId: string,
    sql: string,
    opts?: { database?: string; profile?: string; previewLimit?: number; startLine?: number },
  ): Promise<{ executionId: string }>;
  run(tabId: string, sql: string, opts?: Parameters<Harness['start']>[2]): Promise<RunView>;
  view(executionId: string): RunView;
  close(): Promise<void>;
}

export interface RunView {
  events: ExecutionEvent[];
  statuses: string[];
  messages: QueryMessage[];
  rows: unknown[][][];
  done: Extract<ExecutionEvent, { type: 'done' }>;
  text: string;
}

export async function createHarness(
  options: Pick<QueryExecutionServiceDeps, 'globalMemoryBudgetBytes' | 'messageLimit'> = {},
): Promise<Harness> {
  const env = testServer();
  const marker = `sqlstudio-qr-${randomBytes(4).toString('hex')}`;
  const storage = createMemoryStorage();
  const store = await ProfileStore.load(storage);
  const credentials = new CredentialStore(storage, createFakeCipher());
  const manager = new ConnectionManager({ profiles: store, credentials, log: silentLogger, workstationId: marker });
  const profiles = new ConnectionProfilesService({ profiles: store, credentials, manager, log: silentLogger });
  const openedFor = new Map<Connection, string>();
  const source: QueryConnectionSource = {
    getProfile: (id) => manager.getProfile(id),
    isConnected: (id) => manager.isConnected(id),
    onDisconnect: (id, l) => manager.onDisconnect(id, l),
    openConnection: async (id, options) => {
      const c = await manager.openConnection(id, options);
      openedFor.set(c, id);
      return c;
    },
  };
  const events: ExecutionEvent[] = [];
  const svc = new QueryExecutionService({ connections: source, log: silentLogger, ...options });
  const draft = (name: string): ConnectionProfileDraft => ({
    name,
    server: env.server,
    port: env.port,
    authType: 'sql',
    username: env.user,
    environment: 'local',
    trustServerCertificate: env.trustCert,
    connectTimeoutMs: 5_000,
  });
  const addProfile = async (name: string) => {
    const p = await profiles.save(draft(name));
    await manager.connect(p.id, { password: env.password });
    return p.id;
  };
  const profileId = await addProfile('Regression A');
  const sink = (e: ExecutionEvent) => {
    events.push(e);
    if (e.type === 'rows' && e.seq !== undefined) {
      const { tabId, executionId, seq } = e;
      setImmediate(() => svc.ack(tabId, executionId, seq));
    }
  };
  const view = (executionId: string): RunView => {
    const mine = events.filter((e) => e.executionId === executionId);
    const rows: unknown[][][] = [];
    let done: RunView['done'] | undefined;
    for (const e of mine) {
      if (e.type === 'resultSet') rows[e.resultIndex] = [];
      if (e.type === 'rows') rows[e.resultIndex]!.push(...e.rows);
      if (e.type === 'done') done = e;
    }
    if (!done) throw new Error('execution has no done event');
    const messages = mine.flatMap((e) => (e.type === 'messages' ? e.messages : []));
    return {
      events: mine,
      statuses: mine.flatMap((e) => (e.type === 'status' ? [e.status] : [])),
      messages,
      rows,
      done,
      text: messages.map((m) => m.text).join('\n'),
    };
  };
  const start: Harness['start'] = (tabId, sql, opts = {}) =>
    svc.execute(
      {
        tabId,
        profileId: opts.profile ?? profileId,
        database: opts.database ?? env.database,
        sql,
        previewLimit: opts.previewLimit ?? 10_000,
        ...(opts.startLine ? { selection: { startLine: opts.startLine, startColumn: 1 } } : {}),
      },
      sink,
    );
  const run: Harness['run'] = async (tabId, sql, opts) => {
    const { executionId } = await start(tabId, sql, opts);
    await svc.whenIdle(tabId);
    return view(executionId);
  };
  return {
    marker,
    manager,
    profiles,
    svc,
    events,
    profileId,
    openedFor,
    addProfile,
    start,
    run,
    view,
    close: async () => {
      await svc.closeAll();
      await manager.disconnectAll();
    },
  };
}
