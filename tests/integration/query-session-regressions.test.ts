/**
 * Regressions: query-session semantics and concurrency (real SQL Server, sqlstudio_test only). Only temp
 * tables are written; transactions are opened without writing and rolled back; USE targets a missing database.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import type { Connection } from 'tedious';
import { assertTestDatabase } from '../../scripts/db/guard';
import { close, connect, scalarQuery } from '../../scripts/db/common';
import { silentLogger } from '@features/connections/main/testing';
import { QueryExecutionService, type ExecutionFinishedInfo } from '@features/query-execution/main/service';
import type { QueryConnectionSource } from '@features/query-execution/main/session';
import { describeDb, testServer } from './helpers';
import { createHarness, type Harness } from './query-harness';

async function waitFor(predicate: () => boolean, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
}

describeDb('query sessions: concurrency, disconnect and context regressions', () => {
  let h: Harness;
  let observer: Connection;

  beforeAll(async () => {
    observer = await connect(testServer(), testServer().database);
    await assertTestDatabase(observer);
  });
  afterAll(async () => {
    await close(observer);
  });
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  const startExecuting = async (tabId: string, sql: string) => {
    const { executionId } = await h.start(tabId, sql);
    await waitFor(() =>
      h.events.some((e) => e.executionId === executionId && e.type === 'status' && e.status === 'executing'),
    );
    await new Promise((r) => setTimeout(r, 300));
    return executionId;
  };

  it('a Run issued while a database switch (USE) is in flight waits for it and keeps the session', async () => {
    await h.run('t1', 'BEGIN TRAN; CREATE TABLE #keep (id int);');
    expect(h.svc.session('t1')).toMatchObject({ connected: true, transactionCount: 1 });

    // query:setContext and query:execute are separate IPC messages: the second is handled on a later macrotask.
    const switching = h.svc.setContext('t1', h.profileId, 'master');
    await new Promise((r) => setImmediate(r));
    const { executionId } = await h.start('t1', 'SELECT COUNT(*) AS n FROM #keep', { database: 'master' });
    await switching;
    await h.svc.whenIdle('t1');

    const r = h.view(executionId);
    expect(r.done.status).toBe('completed');
    expect(r.rows[0]).toEqual([[0]]);
    expect(h.svc.session('t1')).toMatchObject({ connected: true, database: 'master', transactionCount: 1 });
    await h.run('t1', 'ROLLBACK');
  });

  it('a Run on another profile while setContext is closing the old session runs on the new profile', async () => {
    const other = await h.addProfile('Regression B');
    await h.run('t1', 'SELECT 1');
    const switching = h.svc.setContext('t1', other);
    await new Promise((r) => setImmediate(r));
    const { executionId } = await h.start('t1', 'SELECT 2 AS x', { profile: other });
    await switching;
    await h.svc.whenIdle('t1');
    expect(h.view(executionId).done.status).toBe('completed');
    expect(h.svc.session('t1')).toMatchObject({ connected: true, profileId: other });
  });

  it('a failing USE before the batch is reported once, with context and no editor line', async () => {
    await h.run('t1', 'SELECT 1');
    const r = await h.run('t1', 'SELECT 2 AS x', { database: 'sqlstudio_test_missing_db', startLine: 40 });
    expect(r.done.status).toBe('failed');
    const errors = r.messages.filter((m) => m.kind === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ number: 911 });
    expect(errors[0]!.editorLine).toBeUndefined();
    expect(errors[0]!.text).toMatch(/^Can't use database 'sqlstudio_test_missing_db': /);
    expect(r.done.error?.line).toBeUndefined();
    expect(h.svc.session('t1')).toMatchObject({ connected: true, database: testServer().database });
  });

  it('disconnecting during a query cancels it and reports the rolled-back transaction', async () => {
    await h.run('t1', 'SELECT 1');
    const executionId = await startExecuting('t1', "BEGIN TRAN; WAITFOR DELAY '00:00:20';");
    await h.manager.disconnect(h.profileId);
    const r = h.view(executionId);
    expect(r.done.status).toBe('cancelled');
    expect(r.done.error).toBeUndefined();
    expect(r.text).not.toContain('connection to the server was lost');
    expect(r.text).toContain('1 open transaction was rolled back by the server (not committed)');
    expect(h.svc.session('t1')).toMatchObject({ connected: false });
  });

  it('finished-execution info (what history records) carries rowsAffected', async () => {
    const finished: ExecutionFinishedInfo[] = [];
    h.svc.onFinished((i) => finished.push(i));
    const r = await h.run('t1', 'CREATE TABLE #h (id int); INSERT INTO #h VALUES (1), (2);');
    expect(r.done.rowsAffected).toBe(2);
    expect(finished[0]).toMatchObject({ rowsAffected: 2 });
  });

  it('cancelling while the session is still logging in returns promptly and never sends the SQL', async () => {
    let opened: Connection | undefined;
    const slow: QueryConnectionSource = {
      getProfile: (id) => h.manager.getProfile(id),
      isConnected: (id) => h.manager.isConnected(id),
      onDisconnect: (id, l) => h.manager.onDisconnect(id, l),
      // A slow login (remote server, TLS, Azure wake-up).
      openConnection: async (id, o) => {
        await new Promise((r) => setTimeout(r, 1_500));
        opened = await h.manager.openConnection(id, o);
        return opened;
      },
    };
    const svc = new QueryExecutionService({ connections: slow, log: silentLogger });
    const events: string[] = [];
    try {
      const { executionId } = await svc.execute(
        { tabId: 'slow', profileId: h.profileId, database: testServer().database, sql: 'SELECT 1', previewLimit: 10 },
        (e) => events.push(e.type === 'done' ? `done:${e.status}` : e.type === 'status' ? e.status : e.type),
      );
      await new Promise((r) => setTimeout(r, 100));
      const t0 = Date.now();
      await svc.cancel('slow', executionId);
      expect(Date.now() - t0).toBeLessThan(1_000);
      expect(events).toContain('done:cancelled');
      expect(events).not.toContain('executing');
      // The login that completes afterwards is closed, not adopted.
      await waitFor(() => opened?.closed === true);
      expect(svc.session('slow').connected).toBe(false);
    } finally {
      await svc.closeAll();
    }
  });

  it('closing tabs (also mid-query) and disconnecting leaves no orphaned query sessions', async () => {
    await h.run('t1', 'SELECT 1');
    await h.start('t2', "WAITFOR DELAY '00:00:20'");
    await new Promise((r) => setTimeout(r, 300));
    await h.svc.closeSession('t2', true);
    await h.svc.closeSession('t1', true);
    await h.run('t3', 'SELECT 1');
    await h.manager.disconnect(h.profileId);
    await new Promise((r) => setTimeout(r, 300));
    const n = await scalarQuery(observer, `SELECT COUNT(*) FROM sys.dm_exec_sessions WHERE host_name = N'${h.marker}'`);
    expect(Number(n)).toBe(0);
  });
});
