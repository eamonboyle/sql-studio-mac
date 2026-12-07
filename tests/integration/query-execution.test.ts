/**
 * query-execution against the real test SQL Server, driving QueryExecutionService directly (no
 * Electron) with a real ConnectionManager and a recording EventSink that acknowledges row batches.
 *
 * Writes only to dbo.__exec_test inside sqlstudio_test (guarded by assertTestDatabase) and to temp
 * tables. KILL targets only sessions this test opened (program_name + host_name marker checked).
 */
import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import type { Connection } from 'tedious';
import { assertTestDatabase } from '../../scripts/db/guard';
import { close, connect, exec, scalarQuery } from '../../scripts/db/common';
import { CredentialStore } from '@features/connections/main/credentials';
import { ConnectionManager } from '@features/connections/main/manager';
import { ProfileStore } from '@features/connections/main/profiles';
import { ConnectionProfilesService } from '@features/connections/main/service';
import { createFakeCipher, createMemoryStorage, silentLogger } from '@features/connections/main/testing';
import type { ConnectionProfileDraft } from '@features/connections/contracts';
import type { CellValue, ColumnInfo, ExecutionEvent, QueryMessage } from '@features/query-execution/contracts';
import { QueryExecutionService } from '@features/query-execution/main/service';
import { QUERY_APP_NAME } from '@features/query-execution/main/session';
import { describeDb, testServer } from './helpers';

interface ResultView {
  columns: ColumnInfo[];
  rows: CellValue[][];
  received: number;
  stored?: number;
  truncated?: boolean;
  done: boolean;
}

interface RunView {
  executionId: string;
  events: ExecutionEvent[];
  statuses: string[];
  messages: QueryMessage[];
  results: ResultView[];
  done: Extract<ExecutionEvent, { type: 'done' }>;
  context?: Extract<ExecutionEvent, { type: 'context' }>;
  rowsEvents: number;
  text: string;
}

describeDb('query-execution (real SQL Server)', () => {
  const marker = `sqlstudio-qe-${randomBytes(4).toString('hex')}`;
  let observer: Connection;
  let manager: ConnectionManager;
  let profiles: ConnectionProfilesService;
  let svc: QueryExecutionService;
  let events: ExecutionEvent[];
  let profileId: string;

  const env = () => testServer();
  const draft = (overrides: Partial<ConnectionProfileDraft> = {}): ConnectionProfileDraft => ({
    name: 'Exec test',
    server: env().server,
    port: env().port,
    authType: 'sql',
    username: env().user,
    environment: 'local',
    trustServerCertificate: env().trustCert,
    connectTimeoutMs: 5_000,
    ...overrides,
  });

  const sink = (e: ExecutionEvent) => {
    events.push(e);
    if (e.type === 'rows' && e.seq !== undefined) {
      const { tabId, executionId, seq } = e;
      setImmediate(() => svc.ack(tabId, executionId, seq));
    }
  };

  function view(executionId: string): RunView {
    const mine = events.filter((e) => e.executionId === executionId);
    const results: ResultView[] = [];
    let done: RunView['done'] | undefined;
    let context: RunView['context'];
    let rowsEvents = 0;
    for (const e of mine) {
      if (e.type === 'resultSet') results[e.resultIndex] = { columns: e.columns, rows: [], received: 0, done: false };
      if (e.type === 'rows') {
        rowsEvents += 1;
        const r = results[e.resultIndex]!;
        for (const row of e.rows) r.rows.push(row);
        r.received = e.received;
      }
      if (e.type === 'resultSetDone') Object.assign(results[e.resultIndex]!, { ...e, done: true });
      if (e.type === 'done') done = e;
      if (e.type === 'context') context = e;
    }
    if (!done) throw new Error('execution has no done event');
    const messages = mine.flatMap((e) => (e.type === 'messages' ? e.messages : []));
    return {
      executionId,
      events: mine,
      statuses: mine.flatMap((e) => (e.type === 'status' ? [e.status] : [])),
      messages,
      results,
      done,
      context,
      rowsEvents,
      text: messages.map((m) => m.text).join('\n'),
    };
  }

  async function start(
    tabId: string,
    sql: string,
    opts: { previewLimit?: number; database?: string; startLine?: number; profile?: string } = {},
  ) {
    return svc.execute(
      {
        tabId,
        profileId: opts.profile ?? profileId,
        database: opts.database ?? env().database,
        sql,
        previewLimit: opts.previewLimit ?? 10_000,
        ...(opts.startLine ? { selection: { startLine: opts.startLine, startColumn: 1 } } : {}),
      },
      sink,
    );
  }

  async function run(tabId: string, sql: string, opts: Parameters<typeof start>[2] = {}): Promise<RunView> {
    const { executionId } = await start(tabId, sql, opts);
    await svc.whenIdle(tabId);
    return view(executionId);
  }

  async function waitFor(predicate: () => boolean, ms = 5_000): Promise<void> {
    const deadline = Date.now() + ms;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error('timed out waiting');
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  beforeAll(async () => {
    observer = await connect(env(), env().database);
    await assertTestDatabase(observer);
    await exec(
      observer,
      "IF OBJECT_ID(N'dbo.__exec_test') IS NULL CREATE TABLE dbo.__exec_test (id int NOT NULL, tag nvarchar(50) NOT NULL)",
    );
  });
  afterAll(async () => {
    await assertTestDatabase(observer);
    await exec(observer, "IF OBJECT_ID(N'dbo.__exec_test') IS NOT NULL DROP TABLE dbo.__exec_test");
    await close(observer);
  });

  beforeEach(async () => {
    const storage = createMemoryStorage();
    const store = await ProfileStore.load(storage);
    const credentials = new CredentialStore(storage, createFakeCipher());
    manager = new ConnectionManager({ profiles: store, credentials, log: silentLogger, workstationId: marker });
    profiles = new ConnectionProfilesService({ profiles: store, credentials, manager, log: silentLogger });
    svc = new QueryExecutionService({ connections: manager, log: silentLogger });
    events = [];
    const p = await profiles.save(draft());
    profileId = p.id;
    await manager.connect(profileId, { password: env().password });
  });
  afterEach(async () => {
    await svc.closeAll();
    await manager.disconnectAll();
  });

  it('runs a SELECT with the full status lifecycle, row counts and completion time', async () => {
    const r = await run('t1', "SELECT 1 AS one, N'two' AS two");
    expect(r.statuses).toEqual(['connecting', 'executing', 'receiving']);
    expect(r.done.status).toBe('completed');
    expect(r.results).toHaveLength(1);
    expect(r.results[0]!.columns.map((c) => [c.ordinal, c.name, c.sqlType])).toEqual([
      [0, 'one', 'int'],
      [1, 'two', 'nvarchar'],
    ]);
    expect(r.results[0]!.rows).toEqual([[1, 'two']]);
    expect(r.messages.map((m) => m.kind)).toEqual(['rowcount', 'system']);
    expect(r.messages[0]!.text).toBe('(1 row affected)');
    expect(r.messages[1]!.text).toMatch(
      /^Completion time: \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}[+-]\d\d:\d\d \(duration /,
    );
    expect(r.context).toMatchObject({ profileId, database: env().database, transactionCount: 0, connected: true });
    expect(svc.session('t1')).toMatchObject({
      connected: true,
      profileId,
      database: env().database,
      transactionCount: 0,
    });
  });

  it('maps an error in selected SQL back to the editor line (Msg 208)', async () => {
    // Selection starts on editor line 10; error is on line 3 of the selection.
    const r = await run('t1', 'SELECT 1;\n\nSELECT * FROM dbo.DoesNotExist;', { startLine: 10 });
    expect(r.done.status).toBe('failed');
    const err = r.messages.find((m) => m.kind === 'error')!;
    expect(err).toMatchObject({ number: 208, severity: 16, state: 1, line: 3, editorLine: 12 });
    expect(err.text).toBe("Invalid object name 'dbo.DoesNotExist'.");
    expect(r.done.error).toMatchObject({ code: 'sql_error', kind: 'sql', number: 208, line: 12 });
  });

  it('runs multiple statements and GO batches, continuing after a failed batch (SSMS semantics)', async () => {
    const sql = [
      "SELECT 'a GO inside a string\nGO\nstill string' AS s;",
      'GO',
      'SELECT 1/0 AS boom;',
      'GO',
      '-- GO in a comment',
      'SELECT 2 AS two; SELECT 3 AS three;',
      'GO 2',
    ].join('\n');
    const r = await run('t1', sql);
    expect(r.done.status).toBe('failed');
    const batches = r.events.flatMap((e) => (e.type === 'batch' ? [[e.batchIndex, e.batchCount, e.startLine]] : []));
    expect(batches).toEqual([
      [0, 3, 1],
      [1, 3, 5],
      [2, 3, 7],
      [2, 3, 7],
    ]);
    expect(r.results[0]!.rows[0]![0]).toBe('a GO inside a string\nGO\nstill string');
    const err = r.messages.find((m) => m.kind === 'error')!;
    expect(err).toMatchObject({ number: 8134, batchIndex: 1, editorLine: 5 });
    // Batch 3 ran twice after the error: two result sets each time.
    expect(r.results.slice(-4).map((x) => x.rows)).toEqual([[[2]], [[3]], [[2]], [[3]]]);
  });

  it('rejects an invalid GO line before sending anything', async () => {
    const r = await run('t1', 'SELECT 1\nGO 0\nSELECT 2');
    expect(r.done).toMatchObject({ status: 'failed', error: { code: 'invalid_go', kind: 'validation', line: 2 } });
    expect(r.results).toHaveLength(0);
    expect(r.text).toContain('Nothing was sent to the server');
  });

  it('captures PRINT / RAISERROR info messages in order with a stored procedure result', async () => {
    const r = await run('t1', 'EXEC dbo.usp_Messages');
    expect(r.done.status).toBe('completed');
    const msgs = r.messages.filter((m) => m.kind === 'print' || m.kind === 'info');
    expect(msgs.map((m) => [m.kind, m.text])).toEqual([
      ['print', 'print: starting'],
      ['info', 'info severity 0: step 1'],
      ['info', 'info severity 10: step 2'],
      ['print', 'print: done'],
    ]);
    expect(msgs[1]).toMatchObject({ number: 50000, procName: 'dbo.usp_Messages' });
    expect(r.results[0]!.rows).toEqual([['finished']]);
    // Order: messages arrive before the result set they precede.
    const order = r.events.flatMap((e) =>
      e.type === 'messages' ? e.messages.map(() => 'message') : e.type === 'resultSet' ? ['resultSet'] : [],
    );
    expect(order.slice(0, 5)).toEqual(['message', 'message', 'message', 'message', 'resultSet']);
  });

  it('returns multiple result sets including a zero-row one with columns, and errors after results', async () => {
    const r = await run('t1', 'EXEC dbo.usp_MultiResult');
    expect(r.results.map((x) => [x.columns.length, x.rows.length, x.done])).toEqual([
      [2, 5, true],
      [4, 0, true],
      [3, 1, true],
    ]);
    expect(r.results[1]!.columns.map((c) => c.name)).toEqual(['OrderId', 'OrderDate', 'Status', 'ShippedAt']);
    expect(r.results[2]!.rows).toEqual([[1, 'two', '3.50']]);

    const e = await run('t1', 'EXEC dbo.usp_ErrorAfterResult');
    expect(e.results[0]!.rows).toEqual([[1]]);
    expect(e.done.status).toBe('failed');
    expect(e.messages.find((m) => m.kind === 'error')).toMatchObject({
      number: 50000,
      severity: 16,
      procName: 'dbo.usp_ErrorAfterResult',
      line: 6,
    });
    expect(e.messages.find((m) => m.kind === 'error')!.editorLine).toBeUndefined();
  });

  it('preserves duplicate column names in order', async () => {
    const r = await run('t1', 'EXEC dbo.usp_DuplicateColumns');
    expect(r.results[0]!.columns.map((c) => [c.ordinal, c.name])).toEqual([
      [0, 'id'],
      [1, 'id'],
      [2, 'name'],
      [3, 'name'],
    ]);
    expect(r.results[0]!.rows).toEqual([[1, 2, 'x', 'y']]);
  });

  it('converts TypeSamples exactly (patched driver: exact decimals, money and datetimeoffset offsets)', async () => {
    const r = await run('t1', 'SELECT * FROM dbo.TypeSamples WHERE Id IN (1, 2, 3, 7) ORDER BY Id');
    const cols = r.results[0]!.columns;
    const at = (row: number, name: string) => r.results[0]!.rows[row]![cols.findIndex((c) => c.name === name)];
    const col = (name: string) => cols.find((c) => c.name === name)!;
    // Row 1: typical
    expect(at(0, 'c_nvarchar')).toBe('Unicode: 😀 🎉 漢字 日本語 한국어 مرحبا بالعالم Ünïcødé ñ é ß');
    expect((at(0, 'c_varchar_max') as string).length).toBe(100_000);
    expect(at(0, 'c_nvarchar_max')).toBe('😀漢'.repeat(20_000));
    expect(at(0, 'c_int')).toBe(2147483647);
    expect(at(0, 'c_bigint')).toBe('9223372036854775807');
    expect(at(0, 'c_smallint')).toBe(32767);
    expect(at(0, 'c_tinyint')).toBe(255);
    expect(at(0, 'c_bit')).toBe(true);
    // Exact via the patched tedious (ADR 0009); unpatched tedious returned 12345678901234567000, 1e14, 922337203685477.6.
    expect(at(0, 'c_decimal')).toBe('12345678901234567890.1234567890');
    expect(col('c_decimal')).toMatchObject({ sqlType: 'decimal', precision: 38, scale: 10 });
    expect(col('c_decimal')).not.toHaveProperty('precisionWarning');
    expect(at(0, 'c_numeric')).toBe('99999999999999.9999');
    expect(at(0, 'c_money')).toBe('922337203685477.5807');
    expect(at(0, 'c_smallmoney')).toBe('214748.3647');
    expect(r.text).not.toContain('significant digits');
    expect(at(0, 'c_float')).toBe(1.7976931348623157e308);
    expect(at(0, 'c_real')).toBe(3.4e38);
    expect(at(0, 'c_date')).toBe('2024-02-29');
    expect(at(0, 'c_time')).toBe('23:59:59.9999999');
    expect(at(0, 'c_datetime')).toBe('2024-02-29 23:59:59.997');
    expect(at(0, 'c_datetime2')).toBe('2024-02-29 23:59:59.1234567');
    // Stored as 2024-02-29T23:59:59.1234567-08:00: shown in its own offset, as SSMS does.
    expect(at(0, 'c_datetimeoffset')).toBe('2024-02-29 23:59:59.1234567 -08:00');
    expect(col('c_datetimeoffset')).not.toHaveProperty('note');
    expect(at(0, 'c_smalldatetime')).toBe('2024-02-29 23:59:00');
    expect(at(0, 'c_uniqueidentifier')).toBe('6F9619FF-8B86-D011-B42D-00C04FC964FF');
    expect(at(0, 'c_binary')).toBe('0x0102030405060708');
    expect(at(0, 'c_varbinary')).toBe('0xDEADBEEF');
    expect(at(0, 'c_varbinary_max')).toBe(`0x${'DEADBEEF'.repeat(2500)}`);
    expect(at(0, 'c_xml')).toBe('<root attr="1"><child>text</child><child/></root>');
    expect(at(0, 'c_json')).toBe('{"a":1,"b":[1,2,3],"c":{"d":"e"},"s":"😀"}');
    expect(at(0, 'c_sql_variant')).toBe(42);
    expect(at(0, 'RowVer')).toMatch(/^0x[0-9A-F]{16}$/);
    expect(col('RowVer').sqlType).toBe('timestamp');
    expect(col('c_nvarchar')).toMatchObject({ length: 200, nullable: true });
    expect(col('c_varchar_max').length).toBe(-1);
    // Row 2: minimums
    expect(at(1, 'c_bigint')).toBe('-9223372036854775808');
    expect(at(1, 'c_decimal')).toBe('-9999999999999999999999999999.9999999999');
    expect(at(1, 'c_numeric')).toBe('-99999999999999.9999');
    expect(at(1, 'c_money')).toBe('-922337203685477.5808');
    expect(at(1, 'c_smallmoney')).toBe('-214748.3648');
    expect(at(1, 'c_date')).toBe('0001-01-01');
    expect(at(1, 'c_time')).toBe('00:00:00.0000000');
    expect(at(1, 'c_datetime')).toBe('1753-01-01 00:00:00.000');
    expect(at(1, 'c_datetime2')).toBe('0001-01-01 00:00:00.0000001');
    expect(at(1, 'c_datetimeoffset')).toBe('0001-01-01 00:00:00.0000000 +00:00');
    expect(at(1, 'c_varbinary')).toBe('0x');
    expect(at(1, 'c_sql_variant')).toBe('variant text');
    // Row 3: all NULLs
    for (const c of cols.slice(2, -1)) expect(at(2, c.name)).toBeNull();
    // Row 7: tiny decimals and max dates
    expect(at(3, 'c_decimal')).toBe('0.0000000001');
    expect(at(3, 'c_numeric')).toBe('0.0001');
    expect(at(3, 'c_money')).toBe('0.0001');
    expect(at(3, 'c_smallmoney')).toBe('0.0001');
    expect(at(3, 'c_real')).toBe(0.1);
    expect(at(3, 'c_time')).toBe('00:00:00.0000001');
    expect(at(3, 'c_datetime2')).toBe('9999-12-31 23:59:59.9999999');
    expect(at(3, 'c_datetimeoffset')).toBe('9999-12-31 23:59:59.9999999 +00:00');
    expect(at(3, 'c_sql_variant')).toBe('2024-01-01 12:00:00.1234567');
  });

  it('keeps long text (100 KB) intact and an exact decimal(38,10) via CAST', async () => {
    const r = await run(
      't1',
      "SELECT REPLICATE(CAST(N'abcdefghij' AS nvarchar(max)), 10240) AS t, CAST(CAST(12345678901234567890.1234567890 AS decimal(38,10)) AS varchar(50)) AS exact",
    );
    expect(r.results[0]!.rows[0]![0]).toBe('abcdefghij'.repeat(10240));
    expect(r.results[0]!.rows[0]![1]).toBe('12345678901234567890.1234567890');
  });

  it('returns exact decimal, money and datetimeoffset edge values (patched tedious, ADR 0009)', async () => {
    const cases: [sql: string, expected: CellValue][] = [
      ["CAST('-99999999999999999999999999.9999999999' AS decimal(38,10))", '-99999999999999999999999999.9999999999'],
      ["CAST('99999999999999999999999999999999999999' AS decimal(38,0))", '99999999999999999999999999999999999999'],
      ["CAST('-99999999999999999999999999999999999999' AS decimal(38,0))", '-99999999999999999999999999999999999999'],
      [
        "CAST('0.12345678901234567890123456789012345678' AS decimal(38,38))",
        '0.12345678901234567890123456789012345678',
      ],
      ["CAST('123456789012345678901234.5678' AS decimal(28,4))", '123456789012345678901234.5678'],
      ["CAST('12345678901234567.89' AS numeric(19,2))", '12345678901234567.89'],
      ['CAST(12.5 AS decimal(9,2))', '12.50'],
      ['CAST(1.5 AS decimal(18,4))', '1.5000'],
      ['CAST(0 AS decimal(18,4))', '0.0000'],
      ["CAST('-0.0001' AS numeric(18,4))", '-0.0001'],
      ['CAST(922337203685477.5807 AS money)', '922337203685477.5807'],
      ['CAST(-922337203685477.5808 AS money)', '-922337203685477.5808'],
      ['CAST(-0.5 AS money)', '-0.5000'],
      ['CAST(0 AS money)', '0.0000'],
      ['CAST(-214748.3648 AS smallmoney)', '-214748.3648'],
      ['CAST(1 AS smallmoney)', '1.0000'],
      ["CAST('2024-06-01T12:00:00.1234567-05:30' AS datetimeoffset(7))", '2024-06-01 12:00:00.1234567 -05:30'],
      ["CAST('2025-01-01T05:00:00.0000001+14:00' AS datetimeoffset(7))", '2025-01-01 05:00:00.0000001 +14:00'],
      ["CAST('2024-02-29T22:00:00-05:30' AS datetimeoffset(7))", '2024-02-29 22:00:00.0000000 -05:30'],
      ["CAST('2024-06-01T12:00:00.12+01:00' AS datetimeoffset(2))", '2024-06-01 12:00:00.12 +01:00'],
      ["CAST('2024-06-01T12:00:00-00:00' AS datetimeoffset(0))", '2024-06-01 12:00:00 +00:00'],
      ["CAST('0001-01-01T00:00:00-14:00' AS datetimeoffset(7))", '0001-01-01 00:00:00.0000000 -14:00'],
      // 02:30 on a US spring-forward day: no local-time conversion anywhere.
      ["CAST('2026-03-08T02:30:00.1234567' AS datetime2(7))", '2026-03-08 02:30:00.1234567'],
      ["CAST('2026-03-08T02:30:00.1234567' AS datetime2(3))", '2026-03-08 02:30:00.123'],
      ["CAST('02:30:00.1234567' AS time(7))", '02:30:00.1234567'],
      ["CAST('23:59:59.9999999' AS time(7))", '23:59:59.9999999'],
      [
        "CAST(CAST('12345678901234567890.1234567890' AS decimal(38,10)) AS sql_variant)",
        '12345678901234567890.1234567890',
      ],
      ['CAST(CAST(922337203685477.5807 AS money) AS sql_variant)', '922337203685477.5807'],
      [
        "CAST(CAST('2024-06-01T12:00:00.1234567-05:30' AS datetimeoffset(7)) AS sql_variant)",
        '2024-06-01 12:00:00.1234567 -05:30',
      ],
    ];
    const r = await run('t1', `SELECT ${cases.map(([sql], i) => `${sql} AS c${i}`).join(', ')}`);
    expect(r.done.status).toBe('completed');
    const row = r.results[0]!.rows[0]!;
    expect(cases.map(([sql], i) => [sql, row[i]])).toEqual(cases.map(([sql, expected]) => [sql, expected]));
    expect(r.text).not.toContain('significant digits');
  });

  it('applies the preview limit while still draining and counting every row', async () => {
    const r = await run('t1', 'SELECT * FROM dbo.BigTable ORDER BY Id', { previewLimit: 1000 });
    expect(r.results[0]).toMatchObject({ received: 100_000, stored: 1000, truncated: true, done: true });
    expect(r.results[0]!.rows).toHaveLength(1000);
    expect(r.results[0]!.rows[999]![0]).toBe(1000);
    expect(svc.getExecutionResults('t1', r.executionId)![0]).toMatchObject({ received: 100_000, truncated: true });
    expect(svc.getExecutionResults('t1', r.executionId)![0]!.rows).toHaveLength(1000);
    expect(svc.getExecutionResults('t1', 'not-latest')).toBeUndefined();
  });

  it('streams 100k rows in bounded batches (performance)', async () => {
    const heapBefore = process.memoryUsage().heapUsed;
    const started = performance.now();
    const r = await run('t1', 'SELECT * FROM dbo.BigTable ORDER BY Id', { previewLimit: 100_000 });
    const ms = performance.now() - started;
    const heapAfter = process.memoryUsage().heapUsed;
    expect(r.results[0]).toMatchObject({ received: 100_000, stored: 100_000, truncated: false });
    expect(r.results[0]!.rows[99_999]![0]).toBe(100_000);
    expect(r.rowsEvents).toBeGreaterThanOrEqual(100);
    expect(r.rowsEvents).toBeLessThanOrEqual(200);
    console.info(
      `[perf] BigTable 100k x 9: ${Math.round(ms)} ms, ${r.rowsEvents} rows events, heap delta ${Math.round((heapAfter - heapBefore) / 1024 / 1024)} MB (incl. test copy)`,
    );
  });

  it('pauses the request while row batches are unacknowledged (slow renderer) and still delivers every row', async () => {
    let unacked = 0;
    let maxUnacked = 0;
    const slowSink = (e: ExecutionEvent) => {
      events.push(e);
      if (e.type === 'rows' && e.seq !== undefined) {
        unacked += 1;
        maxUnacked = Math.max(maxUnacked, unacked);
        const { tabId, executionId, seq } = e;
        setTimeout(() => {
          unacked -= 1;
          svc.ack(tabId, executionId, seq);
        }, 25);
      }
    };
    const { executionId } = await svc.execute(
      {
        tabId: 't1',
        profileId,
        database: env().database,
        sql: 'SELECT TOP (20000) * FROM dbo.BigTable ORDER BY Id',
        previewLimit: 100_000,
      },
      slowSink,
    );
    await svc.whenIdle('t1');
    const r = view(executionId);
    expect(r.results[0]).toMatchObject({ received: 20_000, stored: 20_000, truncated: false });
    expect(r.results[0]!.rows.map((row) => row[0])).toEqual(Array.from({ length: 20_000 }, (_, i) => i + 1));
    // maxInFlight is 4: the request pauses at 4 unacknowledged batches (one more may already be buffered).
    expect(maxUnacked).toBeLessThanOrEqual(5);
  });

  it('cancels a running query within ~2s and the tab runs again afterwards', async () => {
    const { executionId } = await start('t1', 'EXEC dbo.usp_Slow @seconds = 30');
    await waitFor(() =>
      events.some((e) => e.executionId === executionId && e.type === 'status' && e.status === 'executing'),
    );
    await new Promise((r) => setTimeout(r, 300));
    const started = Date.now();
    await svc.cancel('t1', executionId);
    expect(Date.now() - started).toBeLessThan(2_000);
    const r = view(executionId);
    expect(r.done.status).toBe('cancelled');
    expect(r.statuses).toContain('cancelling');
    expect(r.text).toContain(
      'Query cancelled. Statements that completed before cancellation are not rolled back automatically; any open transaction remains open (@@TRANCOUNT = 0).',
    );
    expect(r.text).not.toMatch(/rolled back(?! automatically)/);
    const again = await run('t1', 'SELECT 1 AS x');
    expect(again.done.status).toBe('completed');
    expect(again.results[0]!.rows).toEqual([[1]]);
  });

  it('ignores a cancel for a stale execution id and rejects a second execute in the same tab', async () => {
    const first = await run('t1', 'SELECT 1');
    const { executionId } = await start('t1', 'EXEC dbo.usp_Slow @seconds = 1');
    await svc.cancel('t1', first.executionId);
    await expect(start('t1', 'SELECT 2')).rejects.toMatchObject({ code: 'busy' });
    await svc.whenIdle('t1');
    expect(view(executionId).done.status).toBe('completed');
  });

  it('runs two tabs concurrently on separate sessions', async () => {
    const started = Date.now();
    const [a, b] = await Promise.all([
      run('tA', 'EXEC dbo.usp_Slow @seconds = 2'),
      run('tB', 'EXEC dbo.usp_Slow @seconds = 2'),
    ]);
    const ms = Date.now() - started;
    expect([a.done.status, b.done.status]).toEqual(['completed', 'completed']);
    expect(ms).toBeLessThan(3_500);
    expect(svc.session('tA').spid).not.toBe(svc.session('tB').spid);
  });

  it('keeps temp tables per tab session and isolates them from other tabs', async () => {
    await run('tA', 'CREATE TABLE #t (id int); INSERT INTO #t VALUES (1), (2);');
    const again = await run('tA', 'SELECT COUNT(*) AS n FROM #t');
    expect(again.results[0]!.rows).toEqual([[2]]);
    const other = await run('tB', 'SELECT COUNT(*) AS n FROM #t');
    expect(other.done.status).toBe('failed');
    expect(other.messages.find((m) => m.kind === 'error')).toMatchObject({ number: 208 });
  });

  it('reports @@TRANCOUNT, supports COMMIT/ROLLBACK, and closeSession refuses with an open transaction', async () => {
    const begin = await run('t1', 'BEGIN TRAN; INSERT INTO #nope SELECT 1 WHERE 1 = 0;');
    expect(begin.context?.transactionCount).toBe(1);
    expect(await svc.closeSession('t1', false)).toEqual({ closed: false, openTransactionCount: 1 });
    expect((await run('t1', 'BEGIN TRAN;')).context?.transactionCount).toBe(2);
    expect((await run('t1', 'COMMIT;')).context?.transactionCount).toBe(1);
    expect((await run('t1', 'ROLLBACK;')).context?.transactionCount).toBe(0);
    expect(await svc.closeSession('t1', false)).toEqual({ closed: true, openTransactionCount: 0 });
    expect(svc.session('t1')).toEqual({ connected: false, transactionCount: 0 });
  });

  it('reports rows affected for DML and rolls back an open transaction on disconnect', async () => {
    await assertTestDatabase(observer);
    const tag = `disc-${randomBytes(3).toString('hex')}`;
    const r = await run(
      't1',
      `BEGIN TRAN; INSERT INTO dbo.__exec_test (id, tag) VALUES (1, N'${tag}'), (2, N'${tag}');`,
    );
    expect(r.done).toMatchObject({ status: 'completed', rowsAffected: 2 });
    expect(r.messages[0]!.text).toBe('(2 rows affected)');
    expect(r.context?.transactionCount).toBe(1);

    await manager.disconnect(profileId);
    const after = view(r.executionId);
    expect(after.text).toContain(
      'Disconnected from Exec test. The session was closed; its temporary tables and SET options are gone. 1 open transaction was rolled back by the server (not committed).',
    );
    expect(after.events.at(-1)).toMatchObject({ type: 'context', connected: false, transactionCount: 0 });
    expect(svc.session('t1').connected).toBe(false);
    expect(Number(await scalarQuery(observer, `SELECT COUNT(*) FROM dbo.__exec_test WHERE tag = N'${tag}'`))).toBe(0);
    await expect(start('t1', 'SELECT 1')).rejects.toMatchObject({ code: 'not_connected' });
  });

  it('reports USE changes and keeps database context isolated per tab; setContext switches database', async () => {
    const use = await run('tA', 'USE master; SELECT DB_NAME() AS db;');
    expect(use.results[0]!.rows).toEqual([['master']]);
    expect(use.context).toMatchObject({ database: 'master' });
    expect(use.messages.some((m) => m.number === 5701)).toBe(false);
    expect(svc.session('tA').database).toBe('master');

    const b = await run('tB', 'SELECT DB_NAME() AS db');
    expect(b.results[0]!.rows).toEqual([[env().database]]);

    // Same profile, other database: USE on the same session; temp tables survive.
    await run('tB', 'CREATE TABLE #keep (id int);');
    const info = await svc.setContext('tB', profileId, 'master');
    expect(info).toMatchObject({ connected: true, database: 'master' });
    const still = await run('tB', "SELECT DB_NAME() AS db, OBJECT_ID(N'tempdb..#keep') AS t", { database: 'master' });
    expect(still.results[0]!.rows[0]![0]).toBe('master');
    expect(still.results[0]!.rows[0]![1]).not.toBeNull();
  });

  it('setContext to another profile refuses with an open transaction unless forced', async () => {
    const other = await profiles.save(draft({ name: 'Other' }));
    await manager.connect(other.id, { password: env().password });
    const r = await run('t1', 'BEGIN TRAN;');
    await expect(svc.setContext('t1', other.id, env().database)).rejects.toMatchObject({ code: 'open_transaction' });
    const info = await svc.setContext('t1', other.id, env().database, true);
    expect(info).toEqual({ connected: false, profileId: other.id, database: env().database, transactionCount: 0 });
    expect(view(r.executionId).text).toContain('1 open transaction was rolled back by the server (not committed)');
    const next = await run('t1', 'SELECT @@TRANCOUNT AS n', { profile: other.id });
    expect(next.results[0]!.rows).toEqual([[0]]);
  });

  it('fails with a clear timeout error using the profile query timeout', async () => {
    const p = await profiles.save(draft({ name: 'Timeout', queryTimeoutMs: 1_000 }));
    await manager.connect(p.id, { password: env().password });
    const r = await run('t1', 'EXEC dbo.usp_Slow @seconds = 5\nGO\nSELECT 1', { profile: p.id });
    expect(r.done).toMatchObject({ status: 'failed', error: { code: 'timeout', kind: 'sql' } });
    expect(r.done.error!.message).toContain('timed out after 1 s');
    expect(r.events.filter((e) => e.type === 'batch')).toHaveLength(1);
    const again = await run('t1', 'SELECT 1 AS ok', { profile: p.id });
    expect(again.done.status).toBe('completed');
  });

  it('detects session loss (KILL) and reconnects only on the next execution', async () => {
    const first = await run('t1', 'CREATE TABLE #gone (id int); SELECT @@SPID AS spid');
    const spid = svc.session('t1').spid!;
    expect(first.results[0]!.rows).toEqual([[spid]]);
    const program = await scalarQuery(
      observer,
      `SELECT program_name FROM sys.dm_exec_sessions WHERE session_id = ${spid} AND host_name = N'${marker}'`,
    );
    expect(program).toBe(QUERY_APP_NAME);
    await exec(observer, `KILL ${spid}`);
    await waitFor(() => !svc.session('t1').connected);
    expect(view(first.executionId).text).toContain(
      "Connection lost. The session's temporary tables, SET options and open transactions are gone (the server rolls back uncommitted work).",
    );
    const next = await run('t1', "SELECT OBJECT_ID(N'tempdb..#gone') AS t");
    expect(next.statuses[0]).toBe('connecting');
    expect(next.text).toMatch(/Opened a new session \(SPID \d+\) because the previous one was lost/);
    expect(next.results[0]!.rows).toEqual([[null]]);
  });

  it('reports a connection lost mid-query once, never re-runs it, and recovers on the next run', async () => {
    await run('t1', 'SELECT 1');
    const spid = svc.session('t1').spid!;
    const program = await scalarQuery(
      observer,
      `SELECT program_name FROM sys.dm_exec_sessions WHERE session_id = ${spid} AND host_name = N'${marker}'`,
    );
    expect(program).toBe(QUERY_APP_NAME);
    const { executionId } = await start('t1', 'EXEC dbo.usp_Slow @seconds = 30\nGO\nSELECT 2');
    await waitFor(() =>
      events.some((e) => e.executionId === executionId && e.type === 'status' && e.status === 'executing'),
    );
    await new Promise((r) => setTimeout(r, 300));
    await exec(observer, `KILL ${spid}`);
    await svc.whenIdle('t1');
    const r = view(executionId);
    expect(r.done).toMatchObject({ status: 'failed', error: { code: 'connection_lost', kind: 'connection' } });
    expect(r.messages.find((m) => m.kind === 'error')).toMatchObject({ number: 596, severity: 21 });
    expect(r.text.match(/Connection lost\./g)).toHaveLength(1);
    expect(r.events.filter((e) => e.type === 'batch')).toHaveLength(1);
    expect(svc.session('t1')).toMatchObject({ connected: false, transactionCount: 0 });
    const next = await run('t1', 'SELECT 3 AS x');
    expect(next.results[0]!.rows).toEqual([[3]]);
  });
});
