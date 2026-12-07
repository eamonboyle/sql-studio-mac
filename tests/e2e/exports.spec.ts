/**
 * M5 exports through the real built app and the real test SQL Server (read-only queries).
 * The native save dialog is stubbed in main via electronApp.evaluate; files are read back from disk.
 * Also measures responsiveness during a 100k-row XLSX export (main event-loop lag + renderer frames),
 * written to artifacts/verification/exports-perf.json.
 */
import { expect, test, type Page } from '@playwright/test';
import { config } from 'dotenv';
import ExcelJS from 'exceljs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, ROOT, setTheme, type LaunchedApp } from './helpers/app';

config({ path: join(ROOT, '.env.test.local'), quiet: true });
const env = {
  server: process.env.SQLSTUDIO_TEST_SERVER ?? 'localhost',
  port: process.env.SQLSTUDIO_TEST_PORT ?? '1433',
  user: process.env.SQLSTUDIO_TEST_USER ?? '',
  password: process.env.SQLSTUDIO_TEST_PASSWORD ?? '',
  database: process.env.SQLSTUDIO_TEST_DATABASE ?? 'sqlstudio_test',
  trustCert: process.env.SQLSTUDIO_TEST_TRUST_CERT === '1',
};
const configured = Boolean(process.env.SQLSTUDIO_TEST_DATABASE && env.user && env.password);
test.skip(!configured, 'No test SQL Server configured (.env.test.local missing or incomplete)');
test.setTimeout(240_000);

const TMP_ROOT = join(ROOT, 'artifacts/verification/tmp');
let app: LaunchedApp | undefined;
let userDataDir: string;
let outDir: string;

test.beforeEach(async () => {
  await mkdir(TMP_ROOT, { recursive: true });
  userDataDir = await mkdtemp(join(TMP_ROOT, 'e2e-exports-'));
  outDir = await mkdtemp(join(TMP_ROOT, 'exports-out-'));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(userDataDir, { recursive: true, force: true });
  await rm(outDir, { recursive: true, force: true });
});

const node = (page: Page, label: string) => page.locator(`[data-testid="explorer-node"][aria-label="${label}"]`);

async function invoke<T>(page: Page, channel: string, input?: unknown): Promise<T> {
  const res = await page.evaluate(([c, i]) => window.sqlStudio.invoke(c as never, i), [channel, input] as const);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value as T;
}

async function queryTab(): Promise<{ app: LaunchedApp; page: Page }> {
  app = await launchApp({ userDataDir });
  await app.setViewport(1280, 800);
  await setTheme(app.page, 'dark');
  const { page } = app;
  await invoke(page, 'connections:save', {
    profile: {
      name: 'Local SQL Server',
      server: env.server,
      port: Number(env.port),
      authType: 'sql',
      username: env.user,
      environment: 'development',
      trustServerCertificate: env.trustCert,
      rememberPassword: true,
    },
    password: env.password,
  });
  await page.reload();
  await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]');
  const connection = page
    .getByTestId('connection-row')
    .filter({ has: page.getByText('Local SQL Server', { exact: true }) });
  await connection.dblclick();
  await expect(connection).toHaveAttribute('data-connection-state', 'connected');
  if ((await connection.getAttribute('aria-expanded')) !== 'true') await connection.dblclick();
  await node(page, env.database).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New query' }).click();
  await expect(page.getByTestId('sql-editor')).toBeVisible();
  return { app, page };
}

async function runSql(page: Page, sql: string): Promise<void> {
  const panel = page.getByTestId('results-panel');
  const before = await panel.getAttribute('data-execution-id');
  await page.getByTestId('sql-editor').locator('.view-lines').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.insertText(sql);
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(panel).not.toHaveAttribute('data-execution-id', before ?? '');
  await expect(panel).toHaveAttribute('data-status', /^(completed|failed|cancelled)$/, { timeout: 60_000 });
}

/** Makes the next native save dialog resolve to `filePath` (or cancel when null). */
async function stubSaveDialog(a: LaunchedApp, filePath: string | null): Promise<void> {
  await a.electronApp.evaluate(({ dialog }, p) => {
    const g = globalThis as { __saveDialogs?: unknown[] };
    g.__saveDialogs = [];
    dialog.showSaveDialog = (async (...args: unknown[]) => {
      g.__saveDialogs!.push(args.at(-1));
      return p ? { canceled: false, filePath: p } : { canceled: true, filePath: '' };
    }) as never;
  }, filePath);
}

const exportMenu = (page: Page) => page.getByTestId('export-menu');
const toast = (page: Page) => page.getByTestId('export-toast').last();

async function shotBoth(a: LaunchedApp, name: string, prepare?: () => Promise<void>): Promise<void> {
  for (const theme of ['dark', 'light'] as const) {
    await setTheme(a.page, theme);
    await prepare?.();
    await a.page.waitForTimeout(250);
    await a.screenshot(`${name}-${theme}-1280x800`);
  }
  await setTheme(a.page, 'dark');
}

test('export menu, CSV options, CSV and XLSX files, toast and cancellation', async () => {
  const { app: a, page } = await queryTab();
  await runSql(
    page,
    'SELECT Id, Label, c_nvarchar, c_varchar, c_varchar_max, c_decimal FROM dbo.TypeSamples ORDER BY Id;',
  );

  // Menu
  await exportMenu(page).click();
  await expect(page.getByRole('menuitem', { name: /Export current result set to CSV/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /Export current result set to Excel/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /Export all result sets to Excel/ })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Copy selected cells' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Copy with headers' })).toBeVisible();
  await shotBoth(a, 'm5-export-menu', async () => {
    if (!(await page.getByRole('menu').isVisible())) await exportMenu(page).click();
  });

  // Copy with headers goes through the grid
  await page.keyboard.press('Escape');
  await page.getByTestId('results-grid').click({ position: { x: 100, y: 60 } });
  await exportMenu(page).click();
  await page.getByRole('menuitem', { name: 'Copy with headers' }).click();
  await expect.poll(() => a.electronApp.evaluate(({ clipboard }) => clipboard.readText())).toMatch(/^[^\n]+\n[^\n]*$/);

  // CSV options
  await exportMenu(page).click();
  await page.getByRole('menuitem', { name: /Export current result set to CSV/ }).click();
  const options = page.getByTestId('csv-options');
  await expect(options).toBeVisible();
  await expect(options).toContainText('Helps Excel on Windows detect UTF-8.');
  await expect(options).toContainText('Prefixes values that start with =, +, - or @ with an apostrophe');
  await shotBoth(a, 'm5-export-csv-options');
  await options.getByRole('radio', { name: 'Semicolon' }).click();
  await options.getByLabel('UTF-8 BOM').click();
  await options.getByRole('radio', { name: 'NULL text' }).click();

  const csvPath = join(outDir, 'types.csv');
  await stubSaveDialog(a, csvPath);
  await options.getByRole('button', { name: 'Choose file…' }).click();
  await expect(toast(page)).toContainText('Exported 7 rows to types.csv');
  await expect(toast(page).getByRole('button', { name: 'Show in Finder' })).toBeVisible();
  const dialogOptions = await a.electronApp.evaluate(
    () => (globalThis as { __saveDialogs?: Array<{ defaultPath: string }> }).__saveDialogs![0],
  );
  expect(dialogOptions!.defaultPath).toMatch(/ - Results 1\.csv$/);
  await shotBoth(a, 'm5-export-toast');

  const text = await readFile(csvPath, 'utf8');
  expect(text.charCodeAt(0)).toBe(0xfeff);
  const body = text.slice(1);
  expect(body.split('\r\n')[0]).toBe('Id;Label;c_nvarchar;c_varchar;c_varchar_max;c_decimal');
  expect(body).toContain('😀 🎉 漢字');
  expect(body).toContain("'=1+1");
  expect(body).toContain('NULL');

  // Options are remembered for the session.
  await exportMenu(page).click();
  await page.getByRole('menuitem', { name: /Export current result set to CSV/ }).click();
  await expect(options.getByRole('radio', { name: 'Semicolon' })).toHaveAttribute('data-state', 'on');
  await expect(options.getByLabel('UTF-8 BOM')).toBeChecked();
  await options.getByRole('button', { name: 'Cancel' }).click();

  // Cancelled save dialog: no file, no toast
  await stubSaveDialog(a, null);
  const toastsBefore = await page.getByTestId('export-toast').count();
  await exportMenu(page).click();
  await page.getByRole('menuitem', { name: /Export current result set to Excel/ }).click();
  await page.waitForTimeout(400);
  expect(await page.getByTestId('export-toast').count()).toBe(toastsBefore);
  expect(await readdir(outDir)).toEqual(['types.csv']);

  // XLSX
  const xlsxPath = join(outDir, 'types.xlsx');
  await stubSaveDialog(a, xlsxPath);
  await exportMenu(page).click();
  await page.getByRole('menuitem', { name: /Export current result set to Excel/ }).click();
  await expect(toast(page)).toContainText('Exported 7 rows to types.xlsx');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(xlsxPath);
  expect(wb.worksheets).toHaveLength(1);
  expect(wb.worksheets[0]!.getRow(1).getCell(2).value).toBe('Label');
  expect(wb.worksheets[0]!.rowCount).toBe(8);

  // Multiple result sets -> all sheets
  await runSql(page, 'EXEC dbo.usp_MultiResult;');
  const multiPath = join(outDir, 'multi.xlsx');
  await stubSaveDialog(a, multiPath);
  await exportMenu(page).click();
  await page.getByRole('menuitem', { name: /Export all result sets to Excel/ }).click();
  await expect(toast(page)).toContainText('Exported 3 result sets');
  const multi = new ExcelJS.Workbook();
  await multi.xlsx.readFile(multiPath);
  expect(multi.worksheets.map((w) => w.name)).toEqual(['Results 1', 'Results 2', 'Results 3']);

  // Disabled on the Messages view
  await page.getByRole('tab', { name: /Messages/ }).click();
  await expect(exportMenu(page)).toBeDisabled();
  expect(a.consoleErrors).toEqual([]);
});

test('preview-limited results say so; stale results are refused with a clear message', async () => {
  const { app: a, page } = await queryTab();
  await runSql(page, 'SELECT * FROM dbo.BigTable ORDER BY Id;');
  await exportMenu(page).click();
  await expect(page.getByRole('menuitem', { name: /Export current result set to CSV/ })).toContainText(
    '10,000 of 100,000 rows',
  );
  await page.keyboard.press('Escape');
  const csvPath = join(outDir, 'big.csv');
  await stubSaveDialog(a, csvPath);
  await exportMenu(page).click();
  await page.getByRole('menuitem', { name: /Export current result set to CSV/ }).click();
  await page.getByTestId('csv-options').getByRole('button', { name: 'Choose file…' }).click();
  await expect(toast(page)).toContainText('Exported 10,000 rows (preview limit — 100,000 rows were returned)');

  const stale = await page.evaluate(async () => {
    const res = await window.sqlStudio.invoke('exports:csv', {
      exportId: 'stale-1',
      tabId: 'no-such-tab',
      executionId: 'old',
      resultIndex: 0,
      options: { delimiter: ',', includeHeaders: true, bom: false, nullAs: '', formulaProtection: true },
    });
    return res.ok ? null : res.error.message;
  });
  expect(stale).toBe('These results are no longer available. Run the query again to export.');
});

test('100k-row Excel export stays responsive and can be cancelled', async () => {
  const { app: a, page } = await queryTab();
  await invoke(page, 'settings:update', { previewRowLimit: 100_000 });
  await runSql(page, 'SELECT * FROM dbo.BigTable ORDER BY Id;');
  await expect(page.getByTestId('result-tab')).toHaveText([/Results \(100,000 rows\)/]);

  // Cancel mid-way: no file left behind.
  const cancelPath = join(outDir, 'cancel.xlsx');
  await stubSaveDialog(a, cancelPath);
  await exportMenu(page).click();
  await page.getByRole('menuitem', { name: /Export current result set to Excel/ }).click();
  await expect(page.getByTestId('export-progress')).toContainText(/Exporting [\d,]+ of 100,000 rows/);
  await page.getByRole('button', { name: 'Cancel export' }).click();
  await expect(toast(page)).toContainText('Export cancelled');
  await expect(page.getByTestId('export-progress')).toHaveCount(0);
  expect(await readdir(outDir)).toEqual([]);

  // Full export with probes: main-process timer lag and renderer frame gaps.
  const bigPath = join(outDir, 'big.xlsx');
  await stubSaveDialog(a, bigPath);
  await a.electronApp.evaluate(() => {
    const g = globalThis as { __lag?: { max: number; samples: number[]; timer: NodeJS.Timeout } };
    const samples: number[] = [];
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      samples.push(now - last - 10);
      last = now;
    }, 10);
    g.__lag = { max: 0, samples, timer };
  });
  const frames = page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const deltas: number[] = [];
        let last = performance.now();
        const tick = () => {
          const now = performance.now();
          deltas.push(now - last);
          last = now;
          if (document.querySelector('[data-testid="export-toast"][data-tone="success"]')) resolve(deltas);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
  const started = Date.now();
  await exportMenu(page).click();
  await page.getByRole('menuitem', { name: /Export current result set to Excel/ }).click();
  await expect(toast(page)).toContainText('Exported 100,000 rows to big.xlsx', { timeout: 120_000 });
  const seconds = (Date.now() - started) / 1000;
  const deltas = await frames;
  const lag = await a.electronApp.evaluate(() => {
    const g = globalThis as unknown as { __lag: { samples: number[]; timer: NodeJS.Timeout } };
    clearInterval(g.__lag.timer);
    const s = [...g.__lag.samples].sort((x, y) => x - y);
    return {
      max: Math.max(0, s.at(-1) ?? 0),
      p99: Math.max(0, s[Math.floor(s.length * 0.99)] ?? 0),
      samples: s.length,
    };
  });
  const sorted = [...deltas].sort((x, y) => x - y);
  const perf = {
    rows: 100_000,
    seconds,
    mainLagMsMax: Math.round(lag.max),
    mainLagMsP99: Math.round(lag.p99),
    rendererFrames: deltas.length,
    rendererFrameMsMax: Math.round(sorted.at(-1) ?? 0),
    rendererFrameMsP99: Math.round(sorted[Math.floor(sorted.length * 0.99)] ?? 0),
  };
  console.log('exports perf', JSON.stringify(perf));
  await mkdir(join(ROOT, 'artifacts/verification'), { recursive: true });
  await writeFile(join(ROOT, 'artifacts/verification/exports-perf.json'), JSON.stringify(perf, null, 2));
  expect(perf.mainLagMsMax).toBeLessThan(250);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(bigPath);
  expect(wb.worksheets[0]!.rowCount).toBe(100_001);
});
