/**
 * Acceptance: brief section 23's 20-step workflow through the REAL built app against the real test SQL Server.
 * One serial test; every step is recorded honestly (passed/failed) in
 * artifacts/verification/acceptance/results.json plus a screenshot per step. Later steps still run after a
 * failure (they may then fail for the same root cause) so the report shows the full picture.
 *
 * Caveat: e2e mode uses a mock keychain, so "remember password" is exercised end-to-end but the encryption
 * backend is the test one, not the macOS Keychain (see docs/verification.md).
 */
import { expect, test, type Page } from '@playwright/test';
import ExcelJS from 'exceljs';
import { Connection, Request } from 'tedious';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, setTheme, type LaunchedApp } from './helpers/app';
import {
  TMP_ROOT,
  VERIFICATION_DIR,
  clickMenuItem,
  clipboardText,
  connectAndExpand,
  connectionRow,
  dbConfigured,
  editorLines,
  expandNode,
  invoke,
  node,
  openSettings,
  runSql,
  saveProfile,
  setEditorText,
  stubSaveDialog,
  testEnv,
} from './helpers/workflow';

test.skip(!dbConfigured, 'No test SQL Server configured (.env.test.local missing or incomplete)');
test.setTimeout(360_000);

const ACCEPTANCE_DIR = join(VERIFICATION_DIR, 'acceptance');
const PROFILE = 'Local SQL Server';
const PROD_PROFILE = 'Orders (production)';

interface StepResult {
  step: number;
  title: string;
  status: 'passed' | 'failed' | 'not-run';
  durationMs: number;
  detail?: string;
  error?: string;
}

const STEP_TITLES = [
  'Launch SQL Studio on macOS',
  'Create and save a SQL Server connection',
  'Connect to the server',
  'Browse accessible databases',
  'Expand tables, views and stored procedures',
  'Inspect table columns, keys and indexes',
  'View a stored procedure definition',
  'Right-click a table and open a SELECT TOP query',
  'Execute the query',
  'Inspect the results',
  'Copy a selection (TSV for Excel)',
  'Export results as CSV',
  'Export results as XLSX',
  'Open another query tab',
  'Execute against a different database without affecting the first tab',
  'Cancel a long-running query',
  'Inspect useful SQL Server errors',
  'Save a SQL file',
  'Reopen previous queries from history',
  'Close and relaunch with safe preferences retained',
];

const results: StepResult[] = STEP_TITLES.map((title, i) => ({ step: i + 1, title, status: 'not-run', durationMs: 0 }));
const facts: Record<string, unknown> = {};

let app: LaunchedApp;
let userDataDir: string;
let outDir: string;
let selectTopTab = 1;
let scratchTab = 2;

const sanitize = (text: string) => (testEnv.password ? text.split(testEnv.password).join('***') : text);

async function step(n: number, fn: () => Promise<string | void>): Promise<void> {
  const record = results[n - 1]!;
  const started = Date.now();
  try {
    await test.step(`${n}. ${record.title}`, async () => {
      record.detail = (await fn()) || undefined;
    });
    record.status = 'passed';
  } catch (error) {
    record.status = 'failed';
    record.error = sanitize(String((error as Error).message ?? error))
      .split('\n')
      .slice(0, 12)
      .join('\n');
  } finally {
    record.durationMs = Date.now() - started;
    await app?.page
      .screenshot({ path: join(ACCEPTANCE_DIR, `step-${String(n).padStart(2, '0')}.png`), scale: 'css' })
      .catch(() => undefined);
  }
}

async function serverVersion(): Promise<string> {
  return new Promise((resolve, reject) => {
    const connection = new Connection({
      server: testEnv.server,
      authentication: { type: 'default', options: { userName: testEnv.user, password: testEnv.password } },
      options: {
        port: Number(testEnv.port),
        database: 'master',
        trustServerCertificate: testEnv.trustCert,
        encrypt: true,
      },
    });
    connection.on('connect', (err) => {
      if (err) return reject(err);
      const request = new Request('SELECT @@VERSION', (e) => {
        connection.close();
        if (e) reject(e);
      });
      request.on('row', (cols) => resolve(String(cols[0]!.value).split('\n')[0]!.trim()));
      connection.execSql(request);
    });
    connection.connect();
  });
}

async function launch(): Promise<LaunchedApp> {
  const launched = await launchApp({ userDataDir });
  await launched.setViewport(1440, 900);
  return launched;
}

const grid = (page: Page) => page.getByTestId('results-grid');
const cell = (page: Page, r: number, c: number) => grid(page).locator(`[data-cell][data-r="${r}"][data-c="${c}"]`);
const tabs = (page: Page) => page.getByTestId('query-tab');
const panel = (page: Page) => page.getByTestId('results-panel');

async function chooseDatabase(page: Page, name: string): Promise<void> {
  await page.getByTestId('database-chip').click();
  await page.getByTestId('database-menu').getByRole('menuitem', { name, exact: true }).click();
  await expect(page.getByTestId('database-chip')).toContainText(name);
}

async function newTab(page: Page): Promise<void> {
  const count = await tabs(page).count();
  await page.getByRole('button', { name: 'New query' }).click();
  await expect(tabs(page)).toHaveCount(count + 1);
  await page.waitForTimeout(150);
}

async function exportViaMenu(item: RegExp): Promise<void> {
  await app.page.getByTestId('export-menu').click();
  await app.page.getByRole('menuitem', { name: item }).click();
}

test.beforeAll(async () => {
  await mkdir(ACCEPTANCE_DIR, { recursive: true });
  await mkdir(TMP_ROOT, { recursive: true });
  userDataDir = await mkdtemp(join(TMP_ROOT, 'acceptance-userdata-'));
  outDir = await mkdtemp(join(TMP_ROOT, 'acceptance-out-'));
});

test.afterAll(async () => {
  await writeFile(
    join(ACCEPTANCE_DIR, 'results.json'),
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        summary: {
          passed: results.filter((r) => r.status === 'passed').length,
          failed: results.filter((r) => r.status === 'failed').length,
          notRun: results.filter((r) => r.status === 'not-run').length,
        },
        facts,
        steps: results,
      },
      null,
      2,
    ),
  );
  await app?.electronApp.close().catch(() => undefined);
  await rm(userDataDir, { recursive: true, force: true });
  await rm(outDir, { recursive: true, force: true });
});

test('the 20-step v1 workflow through the real app and real SQL Server', async () => {
  const run = async () => {
    facts.sqlServer = await serverVersion().catch((e: Error) => `unavailable: ${sanitize(e.message)}`);

    await step(1, async () => {
      app = await launch();
      await setTheme(app.page, 'dark');
      await expect(app.page.getByTestId('app-shell')).toHaveAttribute('data-ready', 'true');
      await expect(connectionRow(app.page, PROFILE)).toHaveCount(0);
      return 'Built app launched with an isolated userData dir; empty explorer';
    });

    await step(2, async () => {
      const { page } = app;
      await page.getByTestId('explorer').getByRole('button', { name: 'New connection' }).first().click();
      const dialog = page.getByRole('dialog', { name: 'New connection' });
      await expect(dialog).toBeVisible();
      await dialog.getByLabel('Name', { exact: true }).fill(PROFILE);
      await dialog.getByRole('radio', { name: 'Development' }).click();
      await dialog.getByLabel('Server', { exact: true }).fill(testEnv.server);
      await dialog.getByLabel('Port', { exact: true }).fill(testEnv.port);
      await dialog.getByLabel('Username', { exact: true }).fill(testEnv.user);
      await dialog.getByLabel('Password', { exact: true }).fill(testEnv.password);
      if (testEnv.trustCert) {
        await dialog.getByRole('button', { name: 'Advanced' }).click();
        await dialog.getByLabel('Trust server certificate').click();
      }
      await dialog.getByRole('button', { name: 'Test connection' }).click();
      await expect(dialog.getByTestId('connection-result')).toHaveAttribute('data-state', 'success');
      await dialog.getByText('Remember password').click();
      await dialog.getByLabel('Password', { exact: true }).press('Enter');
      await expect(dialog).toBeHidden();
      const [profile] = await invoke<Array<{ name: string; hasSavedPassword: boolean }>>(page, 'connections:list');
      expect(profile).toMatchObject({ name: PROFILE, hasSavedPassword: true });
      return 'Dialog Test succeeded; saved with remember password (mock keychain in e2e)';
    });

    await step(3, async () => {
      const row = connectionRow(app.page, PROFILE);
      const auto = (await row.getAttribute('data-connection-state')) === 'connected';
      if (!auto) await row.dblclick();
      await expect(row).toHaveAttribute('data-connection-state', 'connected');
      await expect(row).toHaveAttribute('data-environment', 'development');
      return auto ? 'Connected automatically on save' : 'Connected by double-click';
    });

    await step(4, async () => {
      const { page } = app;
      await connectAndExpand(page, PROFILE);
      await expect(node(page, testEnv.database)).toBeVisible();
      await expect(node(page, 'System databases')).toBeVisible();
      await expect(node(page, 'Databases').getByTestId('explorer-count')).toHaveText(/\d+/);
    });

    await step(5, async () => {
      const { page } = app;
      await expandNode(page, testEnv.database);
      await expandNode(page, 'Tables');
      await expect(node(page, 'sales.Orders')).toBeVisible();
      await expandNode(page, 'Views');
      await expect(node(page, 'dbo.vw_CustomerOrders')).toBeVisible();
      await expandNode(page, 'Stored procedures');
      await expect(node(page, 'dbo.usp_WithParams')).toBeVisible();
      await page.mouse.move(0, 0);
    });

    await step(6, async () => {
      const { page } = app;
      await node(page, 'sales.Orders').dblclick();
      const inspector = page.getByTestId('schema-inspector');
      await expect(inspector.getByTestId('inspector-title')).toHaveText('sales.Orders');
      const columns = inspector.getByTestId('inspector-columns');
      await expect(columns.locator('tbody tr')).toHaveCount(6);
      await expect(columns).toContainText('OrderId');
      await expect(columns.getByTestId('inspector-fk-ref')).toHaveAttribute('aria-label', /\[sales\]\.\[Customers\]/);
      await inspector.getByTestId('inspector-tab-foreignKeys').click();
      await expect(inspector.getByTestId('inspector-foreign-keys')).toContainText('Customers');
      await inspector.getByTestId('inspector-tab-indexes').click();
      await expect(inspector.getByTestId('inspector-indexes')).toContainText('Primary key');
      await expect(inspector.getByTestId('inspector-indexes')).toContainText('IX_Orders_Open');
      await page.keyboard.press('Escape');
      await expect(inspector).toBeHidden();
      return 'Columns (PK/FK/identity), foreign keys tab, indexes tab (PK + filtered IX_Orders_Open)';
    });

    await step(7, async () => {
      const { page } = app;
      await node(page, 'dbo.usp_WithParams').dblclick();
      const inspector = page.getByTestId('schema-inspector');
      await expect(inspector.getByTestId('inspector-tab-definition')).toHaveAttribute('data-state', 'active');
      await expect(inspector.getByTestId('inspector-definition-editor').locator('.view-lines')).toContainText(
        'CREATE PROCEDURE dbo.usp_WithParams',
      );
      await page.keyboard.press('Escape');
      await expect(inspector).toBeHidden();
    });

    await step(8, async () => {
      const { page } = app;
      const before = await tabs(page).count();
      await node(page, 'sales.Orders').click({ button: 'right' });
      await page.getByTestId('explorer-menu').getByRole('menuitem', { name: 'Select top 1000 rows' }).click();
      await expect(tabs(page)).toHaveCount(before + 1);
      selectTopTab = before;
      await expect(editorLines(page)).toContainText('SELECT TOP (1000)');
      await expect(editorLines(page)).toContainText('[sales].[Orders]');
    });

    await step(9, async () => {
      const { page } = app;
      // Select top auto-runs (documented SSMS-style exception); no Cmd+Enter needed.
      await expect(panel(page)).toHaveAttribute('data-status', 'completed', { timeout: 30_000 });
      await expect(page.getByTestId('result-tab')).toHaveText([/^Results \(5 rows\)$/]);
      return 'Auto-ran on open; completed without pressing Cmd+Enter';
    });

    await step(10, async () => {
      const { page } = app;
      const headers = await grid(page).getByRole('columnheader').allTextContents();
      expect(headers).toEqual(expect.arrayContaining(['OrderId', 'CustomerId', 'Status', 'ShippedAt']));
      await expect(page.getByTestId('status-rows')).toHaveText('5 rows');
      const nulls = grid(page).locator('.italic', { hasText: /^NULL$/ });
      expect(await nulls.count()).toBeGreaterThan(0);
      return `Headers: ${headers.join(', ')}; 5 rows; NULL rendered distinctly (${await nulls.count()} cells)`;
    });

    await step(11, async () => {
      const { page } = app;
      await cell(page, 0, 0).click();
      await cell(page, 1, 2).click({ modifiers: ['Shift'] });
      await expect(grid(page).locator('[aria-selected="true"]')).toHaveCount(6);
      await page.keyboard.press('Meta+C');
      const expected = await Promise.all(
        [0, 1].map(async (r) =>
          (await Promise.all([0, 1, 2].map((c) => cell(page, r, c).innerText()))).map((t) => t.trim()).join('\t'),
        ),
      );
      await expect.poll(() => clipboardText(app)).toBe(expected.join('\n'));
      const text = await clipboardText(app);
      expect(text.split('\n')).toHaveLength(2);
      expect(text.split('\n')[0]!.split('\t')).toHaveLength(3);
      return 'Clipboard is TSV, 2 rows × 3 columns, equal to the selected cells';
    });

    await step(12, async () => {
      const { page } = app;
      const csv = join(outDir, 'orders.csv');
      await exportViaMenu(/Export current result set to CSV/);
      await expect(page.getByTestId('csv-options')).toBeVisible();
      await stubSaveDialog(app, csv);
      await page.getByTestId('csv-options').getByRole('button', { name: 'Choose file…' }).click();
      await expect(page.getByTestId('export-toast').last()).toContainText('Exported 5 rows to orders.csv');
      const text = (await readFile(csv, 'utf8')).replace(/^\uFEFF/, '');
      const lines = text.trim().split(/\r?\n/);
      expect(lines).toHaveLength(6);
      expect(lines[0]).toContain('OrderId');
      return `Wrote ${(await stat(csv)).size} bytes; header + 5 rows read back`;
    });

    await step(13, async () => {
      const { page } = app;
      const xlsx = join(outDir, 'orders.xlsx');
      await stubSaveDialog(app, xlsx);
      await exportViaMenu(/Export current result set to Excel/);
      await expect(page.getByTestId('export-toast').last()).toContainText('Exported 5 rows to orders.xlsx');
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile(xlsx);
      const sheet = wb.worksheets[0]!;
      expect(sheet.rowCount).toBe(6);
      expect(String(sheet.getRow(1).getCell(1).value)).toBe('OrderId');
      return `Workbook read back with exceljs: 1 sheet, ${sheet.rowCount} rows`;
    });

    await step(14, async () => {
      await newTab(app.page);
      scratchTab = (await tabs(app.page).count()) - 1;
      await expect(app.page.getByTestId('connection-chip')).toContainText(PROFILE);
    });

    await step(15, async () => {
      const { page } = app;
      await chooseDatabase(page, 'master');
      await runSql(page, 'SELECT DB_NAME() AS db');
      await expect(grid(page)).toContainText('master');
      await expect(page.getByTestId('status-database')).toHaveText('master');
      await tabs(page).nth(selectTopTab).click();
      await expect(page.getByTestId('database-chip')).toContainText(testEnv.database);
      await expect(grid(page)).toContainText('ShippedAt');
      await expect(page.getByTestId('result-tab')).toHaveText([/^Results \(5 rows\)$/]);
      await expect(editorLines(page)).toContainText('[sales].[Orders]');
      await tabs(page).nth(scratchTab).click();
      await expect(page.getByTestId('database-chip')).toContainText('master');
      return 'Tab 3 ran SELECT DB_NAME() on master; tab 2 kept sqlstudio_test, its SQL and its 5-row results';
    });

    await step(16, async () => {
      const { page } = app;
      await chooseDatabase(page, testEnv.database);
      await setEditorText(page, 'EXEC dbo.usp_Slow 30;');
      await page.keyboard.press('Meta+Enter');
      await expect(page.getByTestId('execution-state')).toContainText('Executing');
      await page.waitForTimeout(1200);
      const started = Date.now();
      await page.getByTestId('stop-button').click();
      await expect(panel(page)).toHaveAttribute('data-status', 'cancelled', { timeout: 8000 });
      const seconds = (Date.now() - started) / 1000;
      expect(seconds).toBeLessThan(5);
      await runSql(page, 'SELECT 1 AS still_works');
      await expect(panel(page)).toHaveAttribute('data-status', 'completed');
      await expect(grid(page)).toContainText('still_works');
      return `Cancelled in ${seconds.toFixed(1)}s (30s procedure); SELECT 1 then succeeded on the same tab`;
    });

    await step(17, async () => {
      const { page } = app;
      await runSql(page, 'SELECT * FROM dbo.NoSuchTable_Acceptance;\nSELECT 2;\nSELECT 3;');
      await expect(panel(page)).toHaveAttribute('data-status', 'failed');
      await page.getByTestId('messages-tab').click();
      const error = page.locator('[data-testid="message-line"][data-kind="error"]');
      await expect(error).toContainText(/Msg 208, Level 16, State 1, Line 1/);
      await expect(error).toContainText("Invalid object name 'dbo.NoSuchTable_Acceptance'.");
      await expect(page.getByTestId('status-cursor')).toHaveText(/^Ln 3,/);
      await error.click();
      await expect(page.getByTestId('status-cursor')).toHaveText('Ln 1, Col 1');
      return 'Msg 208, Level 16, State 1, Line 1 shown; click moved the cursor from Ln 3 to Ln 1';
    });

    let savedFile = '';
    await step(18, async () => {
      const { page } = app;
      const sql = "-- Open orders\nSELECT OrderId, Status\nFROM sales.Orders\nWHERE Status = N'Open';\n";
      await setEditorText(page, sql);
      savedFile = join(outDir, 'open-orders.sql');
      await stubSaveDialog(app, savedFile);
      await clickMenuItem(app, 'Save');
      await expect(tabs(page).filter({ hasText: 'open-orders.sql' })).toHaveCount(1);
      expect(await readFile(savedFile, 'utf8')).toBe(sql);
      await expect(tabs(page).filter({ hasText: 'open-orders.sql' })).not.toHaveAttribute('data-dirty', 'true');
      return 'Untitled tab saved through the (stubbed) native dialog; bytes on disk equal the editor text';
    });

    await step(19, async () => {
      const { page } = app;
      const dialog = await openSettings(app, 'privacy');
      await dialog.getByRole('switch', { name: 'Keep query history' }).click();
      await expect
        .poll(() =>
          page.evaluate(async () => {
            const res = await window.sqlStudio.invoke('settings:get', undefined);
            return res.ok ? (res.value as { historyEnabled: boolean }).historyEnabled : null;
          }),
        )
        .toBe(true);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();

      await newTab(page);
      await chooseDatabase(page, testEnv.database);
      await runSql(page, "SELECT N'acceptance-history-marker' AS marker");
      await clickMenuItem(app, 'Show Query History');
      const historyRows = page.getByTestId('history-row');
      await expect(historyRows.first()).toContainText('acceptance-history-marker');
      await historyRows.first().click();
      const tabCount = await tabs(page).count();
      await page.getByTestId('history-open').click();
      await expect(tabs(page)).toHaveCount(tabCount + 1);
      await expect(editorLines(page)).toContainText('acceptance-history-marker');
      await expect(panel(page)).not.toHaveAttribute('data-status', /^(running|completed|failed|cancelled)$/);
      await page.waitForTimeout(1200);
      await expect(historyRows).toHaveCount(1);
      return 'History enabled in Settings > Privacy; reopened entry in a new tab, not executed (history count unchanged)';
    });

    await step(20, async () => {
      let { page } = app;
      await saveProfile(page, { name: PROD_PROFILE, environment: 'production', rememberPassword: true });
      await setTheme(page, 'light');
      // Drag the explorer separator so the layout differs from the default.
      const separator = page.getByRole('separator').first();
      const box = (await separator.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + 200);
      await page.mouse.down();
      await page.mouse.move(box.x + 90, box.y + 200, { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(1200);
      const layoutBefore = await invoke<{ explorerWidth: number }>(page, 'workspace:getLayout');
      expect(layoutBefore.explorerWidth).not.toBe(260);
      const tabTitlesBefore = await tabs(page).getByTestId('query-tab-title').allTextContents();
      expect(tabTitlesBefore).toContain('open-orders.sql');
      await page.waitForTimeout(1200);

      await app.electronApp.close();
      app = await launch();
      page = app.page;

      expect(await invoke<{ explorerWidth: number }>(page, 'workspace:getLayout')).toMatchObject({
        explorerWidth: layoutBefore.explorerWidth,
      });
      const settings = await invoke<{ historyEnabled: boolean; theme: string }>(page, 'settings:get');
      expect(settings).toMatchObject({ historyEnabled: true, theme: 'light' });
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await expect(tabs(page).getByTestId('query-tab-title')).toHaveText(tabTitlesBefore);
      await expect(connectionRow(page, PROFILE)).toHaveAttribute('data-connection-state', 'disconnected');
      await expect(connectionRow(page, PROD_PROFILE)).toHaveAttribute('data-connection-state', 'disconnected');
      const profiles = await invoke<Array<{ name: string; hasSavedPassword: boolean }>>(page, 'connections:list');
      expect(profiles.map((p) => p.name).sort()).toEqual([PROFILE, PROD_PROFILE].sort());
      expect(profiles.every((p) => p.hasSavedPassword)).toBe(true);

      // No userData file may contain the password in plaintext.
      await app.electronApp.close();
      const walk = async (dir: string): Promise<string[]> => {
        const out: string[] = [];
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const path = join(dir, entry.name);
          if (entry.isDirectory()) out.push(...(await walk(path)));
          else if (entry.isFile()) out.push(path);
        }
        return out;
      };
      const files = await walk(userDataDir);
      const leaks: string[] = [];
      for (const file of files) {
        const data = await readFile(file).catch(() => undefined);
        if (data?.includes(testEnv.password)) leaks.push(file.replace(userDataDir, '<userData>'));
      }
      expect(leaks).toEqual([]);
      app = await launch();
      return `Layout (explorer ${layoutBefore.explorerWidth}px), settings, tabs and profiles restored; no auto-connect (incl. production); ${files.length} userData files scanned, password not present`;
    });
  };

  await run();
  const failed = results.filter((r) => r.status === 'failed');
  expect(failed.map((r) => `${r.step}. ${r.title}: ${r.error?.split('\n')[0]}`)).toEqual([]);
});
