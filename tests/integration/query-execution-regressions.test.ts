/**
 * Regressions: values, row counts and session bookkeeping (real SQL Server, sqlstudio_test only). Only temp
 * tables/procs and transactions that are rolled back are used.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { MESSAGE_LIMIT } from '@features/query-execution/main/session';
import { describeDb } from './helpers';
import { createHarness, type Harness } from './query-harness';

describeDb('query execution: value and bookkeeping regressions', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  it('shows sql_variant holding date/time/datetime2/smalldatetime/real like the base type (SSMS)', async () => {
    const r = await h.run(
      't1',
      `SELECT CAST(CAST('12:34:56.1234567' AS time(7)) AS sql_variant) AS t,
              CAST(CAST('2024-02-29' AS date) AS sql_variant) AS d,
              CAST(CAST('2024-02-29 12:34:56.12' AS datetime2(2)) AS sql_variant) AS dt2,
              CAST(CAST('2024-02-29 12:34' AS smalldatetime) AS sql_variant) AS sdt,
              CAST(CAST(0.1 AS real) AS sql_variant) AS r,
              CAST(CAST('9999-12-31 23:59:59.9999999' AS datetime2(7)) AS sql_variant) AS dmax,
              CAST(CAST('00:00:00' AS time(0)) AS sql_variant) AS t0,
              CAST(CAST('0001-01-01' AS date) AS sql_variant) AS dmin`,
    );
    expect(r.rows[0]![0]).toEqual([
      '12:34:56.1234567',
      '2024-02-29',
      '2024-02-29 12:34:56.12',
      '2024-02-29 12:34:00',
      0.1,
      '9999-12-31 23:59:59.9999999',
      '00:00:00',
      '0001-01-01',
    ]);
  });

  it('reports @@TRANCOUNT as unknown (not 0) when SET NOEXEC makes the post-execution probe return no row', async () => {
    await h.run('t1', 'BEGIN TRAN; SET NOEXEC ON;');
    expect(h.svc.session('t1')).toMatchObject({ connected: true, transactionCount: null });
    // Unknown is treated like an open transaction: closing without force is refused.
    expect(await h.svc.closeSession('t1', false)).toEqual({ closed: false, openTransactionCount: null });
    await expect(h.svc.setContext('t1', await h.addProfile('Regression B'))).rejects.toMatchObject({
      code: 'open_transaction',
    });
    // Once the probe works again the count is known again.
    await h.run('t1', 'SET NOEXEC OFF;');
    expect(h.svc.session('t1').transactionCount).toBe(1);
    await h.run('t1', 'ROLLBACK');
  });

  it('done.rowsAffected sums DML counts including DML with OUTPUT and SELECT INTO, never SELECTs', async () => {
    const r = await h.run(
      't1',
      `CREATE TABLE #o (id int); INSERT INTO #o VALUES (1), (2), (3);
       UPDATE #o SET id = id + 1 OUTPUT inserted.id;
       SELECT * FROM #o;
       SELECT * INTO #p FROM #o;
       DELETE FROM #p OUTPUT deleted.id WHERE id > 3;
       MERGE #o AS t USING (SELECT 9 AS id) s ON t.id = s.id WHEN NOT MATCHED THEN INSERT (id) VALUES (s.id) OUTPUT $action;
       DECLARE @x int; SELECT @x = MAX(id) FROM #o;`,
    );
    // INSERT 3 + UPDATE 3 + SELECT INTO 3 + DELETE 1 + MERGE 1; the two SELECTs are not counted.
    expect(r.done.rowsAffected).toBe(11);
  });

  it('batches 30k PRINT messages into few events, keeps the first MESSAGE_LIMIT and counts the rest', async () => {
    const t0 = Date.now();
    const r = await h.run(
      't1',
      "DECLARE @i int = 0; WHILE @i < 30000 BEGIN PRINT CONCAT('line ', @i); SET @i += 1; END",
    );
    const ms = Date.now() - t0;
    const prints = r.messages.filter((m) => m.kind === 'print');
    expect(prints).toHaveLength(MESSAGE_LIMIT);
    expect(prints.at(-1)!.text).toBe(`line ${MESSAGE_LIMIT - 1}`);
    // SET @i += 1 sends a SELECT-type DONE count; SSMS doesn't show it and neither do we.
    expect(r.messages.some((m) => m.kind === 'rowcount')).toBe(false);
    expect(r.text).toContain('20,000 more messages were not shown (message limit).');
    expect(r.events.filter((e) => e.type === 'messages').length).toBeLessThan(100);
    expect(ms).toBeLessThan(1_500);
  });

  it('never caps errors, and keeps messages in server order around result sets', async () => {
    const small = await createHarness({ messageLimit: 3 });
    try {
      const r = await small.run(
        't1',
        "PRINT 'a'; PRINT 'b'; SELECT 1 AS x; PRINT 'c'; PRINT 'd'; RAISERROR('e1', 16, 1); PRINT 'e'; RAISERROR('e2', 16, 1);",
      );
      expect(r.messages.filter((m) => m.kind === 'error').map((m) => m.text)).toEqual(['e1', 'e2']);
      expect(r.messages.filter((m) => m.kind === 'print' || m.kind === 'rowcount').map((m) => m.text)).toEqual([
        'a',
        'b',
        '(1 row affected)',
      ]);
      expect(r.text).toContain('3 more messages were not shown');
      const order = r.events.flatMap((e) =>
        e.type === 'messages' ? e.messages.map((m) => m.text) : e.type === 'resultSet' ? ['<resultSet>'] : [],
      );
      expect(order.slice(0, 4)).toEqual(['a', 'b', '<resultSet>', '(1 row affected)']);
    } finally {
      await small.close();
    }
  });

  it('stops storing rows at the global (all tabs) budget, says so, and frees it when a tab closes', async () => {
    const budget = 512 * 1024;
    const small = await createHarness({ globalMemoryBudgetBytes: budget });
    try {
      const sql = 'SELECT TOP 5000 * FROM dbo.BigTable ORDER BY 1';
      const first = await small.run('t1', sql);
      expect(first.events.find((e) => e.type === 'resultSetDone')).toMatchObject({ received: 5000, truncated: true });
      expect(first.text).toContain('results across all tabs reached the total memory limit');
      expect(small.svc.storedBytes).toBeLessThanOrEqual(budget);
      const second = await small.run('t2', sql);
      expect(second.rows[0]).toHaveLength(0);
      expect(second.text).toContain('total memory limit');
      await small.svc.closeSession('t1', true);
      const third = await small.run('t2', 'SELECT TOP 100 * FROM dbo.BigTable ORDER BY 1');
      expect(third.rows[0]).toHaveLength(100);
      expect(third.text).not.toContain('memory limit');
    } finally {
      await small.close();
    }
  });

  it('cancelling a GO-repeat loop stops it promptly and the session stays usable', async () => {
    const { executionId } = await h.start('t1', "WAITFOR DELAY '00:00:00.200'\nGO 50");
    await new Promise((r) => setTimeout(r, 700));
    const t0 = Date.now();
    await h.svc.cancel('t1', executionId);
    expect(Date.now() - t0).toBeLessThan(1_000);
    const r = h.view(executionId);
    expect(r.done.status).toBe('cancelled');
    expect(r.events.filter((e) => e.type === 'batch').length).toBeLessThan(10);
    expect((await h.run('t1', 'SELECT 1 AS x')).rows[0]).toEqual([[1]]);
  });

  it('a cancel racing with completion leaves exactly one done and a usable session', async () => {
    for (let i = 0; i < 20; i++) {
      const { executionId } = await h.start('t1', 'SELECT 1 AS x');
      await h.svc.cancel('t1', executionId);
      await h.svc.whenIdle('t1');
      expect(h.view(executionId).events.filter((e) => e.type === 'done')).toHaveLength(1);
    }
    expect((await h.run('t1', 'SELECT 2 AS y')).rows[0]).toEqual([[2]]);
  });

  it('keeps rowcount messages, PRINT/RAISERROR/error ordering, proc error procName and line mapping', async () => {
    await h.run(
      't1',
      'CREATE PROCEDURE #p AS BEGIN SELECT 1 AS a; DECLARE @t TABLE (i int); INSERT @t VALUES (1), (2), (3); END',
    );
    const r = await h.run(
      't1',
      "SELECT 1 AS a\nGO\n\nEXEC #p; PRINT 'p';\nRAISERROR('boom', 16, 1);\nSELECT * FROM dbo.__nope__",
      {
        startLine: 10,
      },
    );
    const msgs = r.messages.filter((m) => m.kind !== 'system').map((m) => [m.kind, m.text, m.editorLine ?? null]);
    expect(msgs).toEqual([
      ['rowcount', '(1 row affected)', null],
      ['rowcount', '(1 row affected)', null],
      ['rowcount', '(3 rows affected)', null],
      ['print', 'p', null],
      ['error', 'boom', 14],
      ['error', "Invalid object name 'dbo.__nope__'.", 15],
    ]);
  });
});
