/**
 * exports against the real test SQL Server: a real execution (QueryExecutionService) feeds the main-side
 * ExportService with an injected save dialog; files are read back (CSV text, XLSX via ExcelJS).
 * Read-only queries only.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { CredentialStore } from '@features/connections/main/credentials';
import { ConnectionManager } from '@features/connections/main/manager';
import { ProfileStore } from '@features/connections/main/profiles';
import { ConnectionProfilesService } from '@features/connections/main/service';
import { createFakeCipher, createMemoryStorage, silentLogger } from '@features/connections/main/testing';
import type { ExecutionEvent } from '@features/query-execution/contracts';
import { QueryExecutionService } from '@features/query-execution/main/service';
import { DEFAULT_CSV_OPTIONS, EXPORT_STALE_MESSAGE, type CsvExportOptions } from '@features/exports/contracts';
import { ExportService, type SaveDialogRequest } from '@features/exports/main/service';
import { describeDb, testServer } from './helpers';

describeDb('exports (real SQL Server)', () => {
  const marker = `sqlstudio-ex-${randomBytes(4).toString('hex')}`;
  let manager: ConnectionManager;
  let svc: QueryExecutionService;
  let exporter: ExportService;
  let profileId: string;
  let dir: string;
  let nextPath: string | undefined;
  let requests: SaveDialogRequest[];
  let progress: Array<{ rowsWritten: number; totalRows: number }>;
  let revealed: string[];

  const env = () => testServer();
  const sink = (e: ExecutionEvent) => {
    if (e.type === 'rows' && e.seq !== undefined) {
      const { tabId, executionId, seq } = e;
      setImmediate(() => svc.ack(tabId, executionId, seq));
    }
  };

  async function run(tabId: string, sql: string, previewLimit = 10_000): Promise<string> {
    const { executionId } = await svc.execute({ tabId, profileId, database: env().database, sql, previewLimit }, sink);
    await svc.whenIdle(tabId);
    return executionId;
  }

  const csvInput = (tabId: string, executionId: string, options: Partial<CsvExportOptions> = {}, resultIndex = 0) => ({
    exportId: randomBytes(4).toString('hex'),
    tabId,
    executionId,
    tabTitle: 'Type: samples/1',
    resultIndex,
    options: { ...DEFAULT_CSV_OPTIONS, ...options },
  });

  /** Minimal RFC 4180 parser for the read-back checks. */
  function parseCsv(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i]!;
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') {
          field += '"';
          i++;
        } else if (c === '"') quoted = false;
        else field += c;
      } else if (c === '"') quoted = true;
      else if (c === ',') {
        row.push(field);
        field = '';
      } else if (c === '\r' && text[i + 1] === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
        i++;
      } else field += c;
    }
    return rows;
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sqlstudio-exports-'));
    nextPath = join(dir, 'out.csv');
    requests = [];
    progress = [];
    revealed = [];
    const storage = createMemoryStorage();
    const store = await ProfileStore.load(storage);
    const credentials = new CredentialStore(storage, createFakeCipher());
    manager = new ConnectionManager({ profiles: store, credentials, log: silentLogger, workstationId: marker });
    const profiles = new ConnectionProfilesService({ profiles: store, credentials, manager, log: silentLogger });
    svc = new QueryExecutionService({ connections: manager, log: silentLogger });
    exporter = new ExportService({
      getResults: (tabId, executionId) => svc.getExecutionResults(tabId, executionId),
      showSaveDialog: async (request) => {
        requests.push(request);
        return nextPath;
      },
      emitProgress: (p) => progress.push(p),
      defaultDirectory: () => dir,
      showItemInFolder: (p) => revealed.push(p),
      log: { info: () => undefined, warn: () => undefined },
    });
    const p = await profiles.save({
      name: 'Export test',
      server: env().server,
      port: env().port,
      authType: 'sql',
      username: env().user,
      environment: 'local',
      trustServerCertificate: env().trustCert,
      connectTimeoutMs: 5_000,
    });
    profileId = p.id;
    await manager.connect(profileId, { password: env().password });
  });
  afterEach(async () => {
    await svc.closeAll();
    await manager.disconnectAll();
    await rm(dir, { recursive: true, force: true });
  });

  it('exports TypeSamples to CSV: Unicode, embedded newlines/quotes, formula protection on and off', async () => {
    const executionId = await run(
      't1',
      'SELECT Id, Label, c_nvarchar, c_varchar, c_decimal, c_bit FROM dbo.TypeSamples ORDER BY Id',
    );
    const res = await exporter.exportCsv(csvInput('t1', executionId));
    expect(res).toMatchObject({
      status: 'saved',
      path: join(dir, 'out.csv'),
      fileName: 'out.csv',
      rowsWritten: 7,
      truncated: false,
    });
    expect(requests[0]!.defaultPath).toBe(join(dir, 'Type samples 1 - Results 1.csv'));
    expect(progress.at(-1)).toMatchObject({ rowsWritten: 7, totalRows: 7 });
    expect(exporter.reveal(join(dir, 'out.csv'))).toBe(true);
    expect(exporter.reveal(join(dir, 'other.csv'))).toBe(false);
    expect(revealed).toEqual([join(dir, 'out.csv')]);

    const text = await readFile(join(dir, 'out.csv'), 'utf8');
    expect(text.charCodeAt(0)).not.toBe(0xfeff);
    const rows = parseCsv(text);
    expect(rows[0]).toEqual(['Id', 'Label', 'c_nvarchar', 'c_varchar', 'c_decimal', 'c_bit']);
    expect(rows).toHaveLength(8);
    expect(rows[1]![2]).toContain('😀 🎉 漢字 日本語 한국어 مرحبا بالعالم');
    expect(rows[1]![4]).toMatch(/^12345678901234567\d*/);
    const nasty = rows.find((r) => r[1] !== undefined && /nasty/i.test(r[1]))!;
    expect(nasty.some((f) => f.includes('\n') || f.includes('"'))).toBe(true);
    const formulas = rows.slice(1).filter((r) => /formula|inject/i.test(r[1] ?? ''));
    expect(formulas.length).toBeGreaterThan(0);
    for (const r of formulas) {
      for (const f of r.slice(2, 4)) expect(f).not.toMatch(/^[=+\-@]/);
    }

    nextPath = join(dir, 'raw.csv');
    await exporter.exportCsv(
      csvInput('t1', executionId, { formulaProtection: false, bom: true, nullAs: 'NULL', delimiter: ',' }),
    );
    const rawText = await readFile(join(dir, 'raw.csv'), 'utf8');
    expect(rawText.charCodeAt(0)).toBe(0xfeff);
    const raw = parseCsv(rawText.slice(1));
    expect(
      raw
        .slice(1)
        .flat()
        .some((f) => /^[=+\-@]/.test(f) && f.length > 1 && !/^-?\d/.test(f)),
    ).toBe(true);
    expect(raw.slice(1).some((r) => r.includes('NULL'))).toBe(true);
  });

  it('exports multiple result sets to one XLSX workbook (one sheet each)', async () => {
    const executionId = await run('t2', 'EXEC dbo.usp_MultiResult');
    nextPath = join(dir, 'multi.xlsx');
    const res = await exporter.exportXlsx({
      exportId: 'x1',
      tabId: 't2',
      executionId,
      tabTitle: 'Multi',
      resultIndexes: 'all',
    });
    expect(res).toMatchObject({ status: 'saved', sheetNames: ['Results 1', 'Results 2', 'Results 3'] });
    expect(requests[0]!.defaultPath).toBe(join(dir, 'Multi - Results.xlsx'));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(join(dir, 'multi.xlsx'));
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Results 1', 'Results 2', 'Results 3']);
    expect(wb.worksheets[1]!.rowCount).toBe(1);

    nextPath = join(dir, 'second.xlsx');
    const one = await exporter.exportXlsx({ exportId: 'x2', tabId: 't2', executionId, resultIndexes: [2] });
    expect(one).toMatchObject({ status: 'saved', sheetNames: ['Results 3'] });
  });

  it('returns cancelled (no file) when the user cancels the dialog or aborts mid-export', async () => {
    const executionId = await run(
      't3',
      'SELECT TOP 5000 a.object_id, a.name FROM sys.all_objects a CROSS JOIN sys.all_columns b',
    );
    nextPath = undefined;
    expect(await exporter.exportCsv(csvInput('t3', executionId))).toEqual({ status: 'cancelled' });

    nextPath = join(dir, 'abort.csv');
    const input = csvInput('t3', executionId);
    let calls = 0;
    const origEmit = progress.push.bind(progress);
    exporter = new ExportService({
      getResults: (t, e) => svc.getExecutionResults(t, e),
      showSaveDialog: async () => nextPath,
      emitProgress: (p) => {
        origEmit(p);
        if (calls++ === 0) exporter.cancel(input.exportId);
      },
      defaultDirectory: () => dir,
      showItemInFolder: () => undefined,
      log: { info: () => undefined, warn: () => undefined },
    });
    expect(await exporter.exportCsv(input)).toEqual({ status: 'cancelled' });
    expect(await readdir(dir)).toEqual([]);
  });

  it('rejects a stale executionId with a clear message and never re-runs SQL', async () => {
    const first = await run('t4', 'SELECT 1 AS a');
    const second = await run('t4', 'SELECT 2 AS a');
    await expect(exporter.exportCsv(csvInput('t4', first))).rejects.toMatchObject({
      code: 'results_unavailable',
      message: EXPORT_STALE_MESSAGE,
    });
    await expect(exporter.exportCsv(csvInput('nope', second))).rejects.toMatchObject({ code: 'results_unavailable' });
    await expect(exporter.exportCsv(csvInput('t4', second, {}, 5))).rejects.toMatchObject({ code: 'result_not_found' });
    expect(requests).toHaveLength(0);
  });

  it('fails cleanly into an unwritable location: typed error, nothing left behind', async () => {
    const executionId = await run('t5', 'SELECT 1 AS a');
    const locked = join(dir, 'locked');
    await mkdir(locked);
    await (await import('node:fs/promises')).chmod(locked, 0o500);
    nextPath = join(locked, 'x.csv');
    try {
      await expect(exporter.exportCsv(csvInput('t5', executionId))).rejects.toMatchObject({ code: 'export_failed' });
      expect(await readdir(locked)).toEqual([]);
      nextPath = join(dir, 'missing-dir', 'x.xlsx');
      await expect(
        exporter.exportXlsx({ exportId: 'e', tabId: 't5', executionId, resultIndexes: 'all' }),
      ).rejects.toMatchObject({ code: 'export_failed', message: expect.stringContaining('does not exist') });
    } finally {
      await (await import('node:fs/promises')).chmod(locked, 0o700);
    }
  });
});
