/**
 * query-history recorder against the real test SQL Server: a real QueryExecutionService and
 * ConnectionManager feed a HistoryStore through the execution-finished hook. Read-only queries only.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { CredentialStore } from '@features/connections/main/credentials';
import { ConnectionManager } from '@features/connections/main/manager';
import { ProfileStore } from '@features/connections/main/profiles';
import { ConnectionProfilesService } from '@features/connections/main/service';
import {
  createFakeCipher,
  createMemoryStorage,
  silentLogger,
  type MemoryStorage,
} from '@features/connections/main/testing';
import type { ExecutionEvent } from '@features/query-execution/contracts';
import { QueryExecutionService } from '@features/query-execution/main/service';
import { HISTORY_FILE } from '@features/query-history/contracts';
import { HistoryStore, type HistoryPolicy } from '@features/query-history/main/store';
import { describeDb, testServer } from './helpers';

describeDb('query-history recorder (real SQL Server)', () => {
  const env = () => testServer();
  let storage: MemoryStorage;
  let manager: ConnectionManager;
  let profiles: ConnectionProfilesService;
  let svc: QueryExecutionService;
  let store: HistoryStore;
  let policy: HistoryPolicy;
  let pending: Promise<unknown>[];

  const draft = (historyEnabled: boolean) => ({
    name: 'History test',
    server: env().server,
    port: env().port,
    authType: 'sql' as const,
    username: env().user,
    environment: 'local' as const,
    trustServerCertificate: env().trustCert,
    connectTimeoutMs: 5_000,
    historyEnabled,
  });

  async function connectProfile(historyEnabled: boolean): Promise<string> {
    const p = await profiles.save(draft(historyEnabled));
    await manager.connect(p.id, { password: env().password });
    return p.id;
  }

  async function run(profileId: string, sql: string, tabId = 't1'): Promise<void> {
    const sink = (e: ExecutionEvent) => {
      if (e.type === 'rows' && e.seq !== undefined) {
        const { tabId: t, executionId, seq } = e;
        setImmediate(() => svc.ack(t, executionId, seq));
      }
    };
    await svc.execute({ tabId, profileId, database: env().database, sql, previewLimit: 1000 }, sink);
    await svc.whenIdle(tabId);
    await Promise.all(pending);
  }

  beforeEach(async () => {
    storage = createMemoryStorage();
    const profileStore = await ProfileStore.load(storage);
    const credentials = new CredentialStore(storage, createFakeCipher());
    manager = new ConnectionManager({ profiles: profileStore, credentials, log: silentLogger });
    profiles = new ConnectionProfilesService({ profiles: profileStore, credentials, manager, log: silentLogger });
    svc = new QueryExecutionService({ connections: manager, log: silentLogger });
    policy = { enabled: true, limit: 1000 };
    pending = [];
    store = new HistoryStore({
      storage,
      getPolicy: async () => policy,
      getProfile: (id) => manager.getProfile(id),
    });
    svc.onFinished((info) => {
      pending.push(
        store.record({
          sql: info.sql,
          profileId: info.profileId,
          database: info.database,
          startedAt: info.startedAt,
          durationMs: info.durationMs,
          status: info.status,
        }),
      );
    });
  });
  afterEach(async () => {
    await svc.closeAll();
    await manager.disconnectAll();
  });

  it('records completed and failed executions with context, and never stores results', async () => {
    const id = await connectProfile(true);
    await run(id, "SELECT N'secret-row-value-8431' AS v");
    await run(id, 'SELECT * FROM dbo.DoesNotExist_History');
    const { entries, total } = await store.list({ limit: 10 });
    expect(total).toBe(2);
    expect(entries[0]).toMatchObject({
      status: 'failed',
      profileId: id,
      profileName: 'History test',
      database: env().database,
    });
    expect(entries[1]).toMatchObject({ status: 'completed', sql: "SELECT N'secret-row-value-8431' AS v" });
    expect(entries[1]!.durationMs).toBeGreaterThanOrEqual(0);
    expect(Object.keys(entries[1]!).sort()).toEqual([
      'database',
      'durationMs',
      'executedAt',
      'id',
      'profileId',
      'profileName',
      'sql',
      'status',
    ]);
    await store.flush();
    const file = storage.files.get(HISTORY_FILE)!;
    // The SQL text is stored (by design); the value the query returned is not.
    expect(file).toContain('SELECT N');
    expect(file.replace(/secret-row-value-8431' AS v/g, '')).not.toContain('secret-row-value-8431');
  });

  it('records a cancelled execution', async () => {
    const id = await connectProfile(true);
    const { executionId } = await svc.execute(
      { tabId: 't1', profileId: id, database: env().database, sql: "WAITFOR DELAY '00:00:30'", previewLimit: 10 },
      () => undefined,
    );
    await new Promise((r) => setTimeout(r, 300));
    await svc.cancel('t1', executionId);
    await Promise.all(pending);
    expect((await store.list({ limit: 5 })).entries[0]).toMatchObject({ status: 'cancelled' });
  });

  it('records nothing when the profile opted out', async () => {
    const id = await connectProfile(false);
    await run(id, 'SELECT 1');
    expect((await store.list({ limit: 10 })).total).toBe(0);
  });

  it('records nothing when history is off globally, and resumes when turned on', async () => {
    const id = await connectProfile(true);
    policy.enabled = false;
    await run(id, 'SELECT 1');
    expect((await store.list({ limit: 10 })).total).toBe(0);
    policy.enabled = true;
    await run(id, 'SELECT 2');
    expect((await store.list({ limit: 10 })).total).toBe(1);
  });

  it('trims to the history limit, keeping the newest', async () => {
    const id = await connectProfile(true);
    policy.limit = 3;
    for (const n of [1, 2, 3, 4, 5]) await run(id, `SELECT ${n}`);
    const { entries, total } = await store.list({ limit: 10 });
    expect(total).toBe(3);
    expect(entries.map((e) => e.sql)).toEqual(['SELECT 5', 'SELECT 4', 'SELECT 3']);
  });
});
