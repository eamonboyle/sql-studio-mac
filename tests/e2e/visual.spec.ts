/**
 * Visual verification (brief section 18): the 18 required screenshots of the real app at 1280×800,
 * 1440×900 and 1920×1080 into artifacts/verification/screenshots/final/<nn>-<name>-<theme>-<w>x<h>.png.
 * Dark is the default; light is captured for #16 (all sizes) and for #3, #9, #11 at 1440×900; #17 is the explicit
 * dark theme shot. One serial run of one app so each screen is shown in a realistic, populated state.
 * Content is the synthetic sqlstudio_test fixture; the password only goes into the app.
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readdir, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, setTheme, type LaunchedApp } from './helpers/app';
import {
  TMP_ROOT,
  VERIFICATION_DIR,
  clickMenuItem,
  connectAndExpand,
  connectionRow,
  dbConfigured,
  expandNode,
  invoke,
  node,
  openSettings,
  stubSaveDialog,
  pasteEditorText,
  runSqlPasted,
  saveProfile,
  testEnv,
} from './helpers/workflow';

test.skip(!dbConfigured, 'No test SQL Server configured (.env.test.local missing or incomplete)');
test.setTimeout(480_000);

const FINAL_DIR = join(VERIFICATION_DIR, 'screenshots/final');
const SIZES = [
  [1280, 800],
  [1440, 900],
  [1920, 1080],
] as const;
const DEV = 'Local development';
const PROD = 'Orders (production)';

let app: LaunchedApp;
let userDataDir: string;
const written: string[] = [];

const tabs = (page: Page) => page.getByTestId('query-tab');

async function applySize(w: number, h: number, theme: 'dark' | 'light'): Promise<void> {
  await app.setViewport(w, h);
  await setTheme(app.page, theme);
  await app.page.mouse.move(0, 0);
  await app.page.waitForTimeout(260);
}

interface ShootOptions {
  /** Re-establish transient UI (menus, scroll) after each resize. */
  prepare?: () => Promise<void>;
  themes?: Array<'dark' | 'light'>;
  /** Also capture a light variant at 1440×900. */
  light1440?: boolean;
}

async function shoot(nn: number, name: string, options: ShootOptions = {}): Promise<void> {
  const capture = async (theme: 'dark' | 'light', w: number, h: number) => {
    await applySize(w, h, theme);
    await options.prepare?.();
    await app.page.waitForTimeout(200);
    const file = `${String(nn).padStart(2, '0')}-${name}-${theme}-${w}x${h}`;
    written.push(await app.screenshot(`final/${file}`));
  };
  for (const theme of options.themes ?? ['dark']) for (const [w, h] of SIZES) await capture(theme, w, h);
  if (options.light1440) await capture('light', 1440, 900);
  await applySize(1440, 900, 'dark');
  await options.prepare?.();
}

async function chooseConnection(page: Page, name: string): Promise<void> {
  await page.getByTestId('connection-chip').click();
  await page
    .getByTestId('connection-menu')
    .getByRole('menuitem', { name: new RegExp(name.replace(/[()]/g, '\\$&')) })
    .click();
  await expect(page.getByTestId('connection-chip')).toContainText(name);
}

async function chooseDatabase(page: Page, name: string): Promise<void> {
  await page.getByTestId('database-chip').click();
  await page.getByTestId('database-menu').getByRole('menuitem', { name, exact: true }).click();
  await expect(page.getByTestId('database-chip')).toContainText(name);
}

async function renameActiveTab(page: Page, title: string): Promise<void> {
  await page.locator('[data-testid="query-tab"][aria-selected="true"]').getByTestId('query-tab-title').dblclick();
  const input = page.getByRole('textbox', { name: 'Tab name' });
  await input.fill(title);
  await input.press('Enter');
}

async function newQueryTab(page: Page, title: string, sql: string, run = false): Promise<void> {
  const count = await tabs(page).count();
  await node(page, testEnv.database).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New query' }).click();
  await expect(tabs(page)).toHaveCount(count + 1);
  await page.waitForTimeout(150);
  await renameActiveTab(page, title);
  if (run) await runSqlPasted(app, sql);
  else await pasteEditorText(app, sql);
}

const REVENUE_SQL = `-- Open order revenue by customer
-- Used for the weekly sales review
WITH open_orders AS (
    SELECT o.OrderId, o.CustomerId, o.OrderDate
    FROM sales.Orders AS o
    WHERE o.Status = N'Open'
      AND o.OrderDate >= '2024-01-01'
)
SELECT c.FullName,
       c.Country,
       oo.OrderId,
       oo.OrderDate,
       SUM(l.LineTotal) AS OrderTotal,
       N'Open order – needs shipping' AS note
FROM open_orders AS oo
INNER JOIN sales.Customers AS c ON c.CustomerId = oo.CustomerId
LEFT JOIN sales.OrderLines AS l ON l.OrderId = oo.OrderId
GROUP BY c.FullName, c.Country, oo.OrderId, oo.OrderDate
HAVING COUNT(*) >= 1
ORDER BY OrderTotal DESC;
GO

SELECT TOP (10) ProductId, Sku, Name, UnitPrice
FROM dbo.Products
WHERE Discontinued = 0;`;

const CUSTOMER_ORDERS_SQL = `SELECT TOP (50)
       c.CustomerId, c.FullName, c.Email, c.Country, c.CreditLimit,
       o.OrderId, o.OrderDate, o.Status, o.ShippedAt, o.Notes
FROM sales.Customers AS c
JOIN sales.Orders AS o ON o.CustomerId = c.CustomerId
ORDER BY c.CustomerId, o.OrderId;`;

test.beforeAll(async () => {
  await mkdir(FINAL_DIR, { recursive: true });
  await mkdir(TMP_ROOT, { recursive: true });
  userDataDir = await mkdtemp(join(TMP_ROOT, 'visual-userdata-'));
  for (const file of await readdir(FINAL_DIR)) if (file.endsWith('.png')) await unlink(join(FINAL_DIR, file));
});

test.afterAll(async () => {
  await writeFile(
    join(FINAL_DIR, 'index.json'),
    JSON.stringify(
      written.map((p) => p.split('/').pop()),
      null,
      2,
    ),
  );
  await app?.electronApp.close().catch(() => undefined);
  await rm(userDataDir, { recursive: true, force: true });
});

test('captures the 18 required screenshots at three viewport sizes', async () => {
  app = await launchApp({ userDataDir });
  const { page } = app;
  await app.setViewport(1440, 900);
  await setTheme(page, 'dark');
  await invoke(page, 'settings:update', { historyEnabled: true });

  // 1. Initial launch and empty state.
  await shoot(1, 'initial-launch');

  // 2. New connection dialog (filled with a realistic dev profile; never saved).
  await page.getByTestId('explorer').getByRole('button', { name: 'New connection' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New connection' });
  await dialog.getByLabel('Name', { exact: true }).fill('Local development');
  await dialog.getByRole('radio', { name: 'Development' }).click();
  await dialog.getByLabel('Server', { exact: true }).fill('localhost');
  await dialog.getByLabel('Port', { exact: true }).fill('1433');
  await dialog.getByLabel('Username', { exact: true }).fill('app_dev');
  await dialog.getByLabel('Password', { exact: true }).fill('example-password');
  await shoot(2, 'new-connection-dialog');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // 3. Connected explorer.
  await saveProfile(page, { name: DEV, environment: 'development', rememberPassword: true });
  await saveProfile(page, { name: PROD, environment: 'production', rememberPassword: true });
  await page.reload();
  await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]');
  await connectAndExpand(page, DEV);
  await expect(node(page, testEnv.database)).toBeVisible();
  await shoot(3, 'connected-explorer', { light1440: true });

  // 4. Expanded database and table hierarchy.
  await expandNode(page, testEnv.database);
  await expandNode(page, 'Tables');
  await expandNode(page, 'sales.Orders');
  await expandNode(page, 'Columns');
  await expandNode(page, 'Views');
  await expandNode(page, 'Stored procedures');
  await shoot(4, 'expanded-hierarchy');

  // 5. Table schema inspector.
  await node(page, 'sales.Customers').dblclick();
  const inspector = page.getByTestId('schema-inspector');
  await expect(inspector.getByTestId('inspector-columns').locator('tbody tr')).toHaveCount(9);
  await shoot(5, 'schema-inspector');
  await page.keyboard.press('Escape');
  await expect(inspector).toBeHidden();

  // 6. Stored procedure definition.
  await node(page, 'dbo.usp_WithParams').dblclick();
  await expect(inspector.getByTestId('inspector-definition-editor').locator('.view-lines')).toContainText(
    'CREATE PROCEDURE',
  );
  await shoot(6, 'stored-procedure-definition');
  await page.keyboard.press('Escape');
  await expect(inspector).toBeHidden();

  // 7. Editor with syntax highlighting (first tab: CTE, joins, comments, N'' strings, GO).
  await chooseConnection(page, DEV);
  await chooseDatabase(page, testEnv.database);
  await pasteEditorText(app, REVENUE_SQL);
  await renameActiveTab(page, 'Open order revenue');
  await page.getByTestId('sql-editor').locator('.view-lines').click();
  await page.keyboard.press('Meta+ArrowUp');
  await shoot(7, 'editor-syntax-highlighting');

  // 8. Multiple tabs (different titles; one unrun/dirty).
  await newQueryTab(page, 'Customer orders', CUSTOMER_ORDERS_SQL, true);
  await newQueryTab(
    page,
    'Stock check',
    'SELECT TOP (10) ProductId, Sku, Name, UnitPrice, Discontinued\nFROM dbo.Products\nORDER BY UnitPrice DESC;',
    true,
  );
  await newQueryTab(
    page,
    'Line items',
    'SELECT l.OrderId, l.LineNumber, p.Name AS Product, l.Quantity, l.UnitPrice, l.LineTotal\nFROM sales.OrderLines AS l\nJOIN dbo.Products AS p ON p.ProductId = l.ProductId\nORDER BY l.OrderId, l.LineNumber;',
    true,
  );
  await shoot(8, 'multiple-tabs');

  // 9. Successful query results (NULLs, mixed types).
  await tabs(page).filter({ hasText: 'Customer orders' }).click();
  await expect(page.getByTestId('result-tab')).toHaveText([/^Results \(\d+ rows?\)$/]);
  await shoot(9, 'query-results', { light1440: true });

  // 10. Multiple result sets.
  await newQueryTab(page, 'Order report', 'EXEC dbo.usp_MultiResult;', true);
  await expect(page.getByTestId('result-tab')).toHaveCount(3);
  await shoot(10, 'multiple-result-sets');

  // 11. SQL error messages.
  await runSqlPasted(
    app,
    "PRINT N'Checking order totals…';\nSELECT o.OrderId, o.OrderTotal\nFROM sales.Orders AS o\nWHERE o.Status = N'Open';",
  );
  await expect(page.getByTestId('messages-tab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[data-testid="message-line"][data-kind="error"]')).toContainText('Msg 207');
  await shoot(11, 'sql-error-messages', { light1440: true });

  // 12. Large result set (BigTable: preview limit banner).
  await newQueryTab(page, 'Big table', 'SELECT * FROM dbo.BigTable ORDER BY Id;', true);
  await expect(page.getByTestId('truncation-banner')).toBeVisible();
  await shoot(12, 'large-result-set', {
    prepare: async () => {
      await page.getByTestId('results-grid').evaluate((el) => (el.scrollTop = 2400 * 22));
    },
  });

  // 13. Export menu open.
  await tabs(page).filter({ hasText: 'Customer orders' }).click();
  await shoot(13, 'export-menu', {
    prepare: async () => {
      if (!(await page.getByRole('menu').isVisible())) await page.getByTestId('export-menu').click();
      await expect(page.getByRole('menuitem', { name: /Export current result set to CSV/ })).toBeVisible();
    },
  });
  await page.keyboard.press('Escape');

  // 14. Query history (opt-in is on for this run).
  await clickMenuItem(app, 'Show Query History');
  await expect(page.getByTestId('history-row').first()).toBeVisible();
  await page.getByTestId('history-row').nth(3).click();
  await shoot(14, 'query-history');
  await page.getByRole('radio', { name: 'Explorer' }).click();

  // 15. Settings.
  await openSettings(app, 'appearance');
  await shoot(15, 'settings');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings-dialog')).toBeHidden();

  // 16 / 17. Light and dark theme: the full workspace (explorer, tabs, editor, results).
  await tabs(page).filter({ hasText: 'Customer orders' }).click();
  await shoot(16, 'light-theme', { themes: ['light'] });
  await shoot(17, 'dark-theme', { themes: ['dark'] });

  // 18. Production indicators: confirm dialog in one shot; rail, run button and status bar in another.
  const prod = connectionRow(page, PROD);
  await prod.dblclick();
  await expect(prod).toHaveAttribute('data-connection-state', 'connected');
  await page.getByRole('button', { name: 'New query' }).click();
  await chooseConnection(page, PROD);
  await chooseDatabase(page, testEnv.database);
  await renameActiveTab(page, 'Orders check');
  await pasteEditorText(
    app,
    "-- Orders awaiting shipment\nSELECT o.OrderId, o.CustomerId, o.OrderDate, o.Status\nFROM sales.Orders AS o\nWHERE o.Status = N'Open'\nORDER BY o.OrderDate;",
  );
  await expect(page.getByTestId('run-button')).toHaveText('Run on production');
  await page.keyboard.press('Meta+Enter');
  const confirm = page.getByTestId('production-prompt');
  await expect(confirm).toBeVisible();
  await shoot(18, 'production-run-confirm', { prepare: async () => expect(confirm).toBeVisible() });
  await confirm.getByRole('button', { name: 'Run on production' }).click();
  await expect(page.getByTestId('results-panel')).toHaveAttribute('data-status', 'completed', { timeout: 30_000 });
  await shoot(18, 'production-indicators');

  expect(app.externalRequests).toEqual([]);
  expect(written).toHaveLength(60);
  await app.electronApp.close();
});

test('records the ~75s demo video of the core workflow at 1440×900', async () => {
  const videoDir = join(VERIFICATION_DIR, 'video');
  await mkdir(videoDir, { recursive: true });
  const demoData = await mkdtemp(join(TMP_ROOT, 'demo-userdata-'));
  const demoOut = await mkdtemp(join(TMP_ROOT, 'demo-out-'));
  const raw = join(videoDir, 'raw');
  await rm(raw, { recursive: true, force: true });
  const demo = await launchApp({
    userDataDir: demoData,
    recordVideo: { dir: raw, size: { width: 1440, height: 900 } },
  });
  const { page } = demo;
  const pause = (ms = 1000) => page.waitForTimeout(ms * 2);
  const video = page.video();
  try {
    await demo.setViewport(1440, 900);
    await setTheme(page, 'dark');
    await invoke(page, 'settings:update', { historyEnabled: true });
    await pause(1500);

    // Connect through the dialog.
    await page.getByTestId('explorer').getByRole('button', { name: 'New connection' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New connection' });
    await dialog.getByLabel('Name', { exact: true }).fill(DEV);
    await pause(400);
    await dialog.getByRole('radio', { name: 'Development' }).click();
    await dialog.getByLabel('Server', { exact: true }).fill(testEnv.server);
    await dialog.getByLabel('Port', { exact: true }).fill(testEnv.port);
    await dialog.getByLabel('Username', { exact: true }).fill(testEnv.user);
    await dialog.getByLabel('Password', { exact: true }).fill(testEnv.password);
    if (testEnv.trustCert) {
      await dialog.getByRole('button', { name: 'Advanced' }).click();
      await dialog.getByLabel('Trust server certificate').click();
    }
    await dialog.getByText('Remember password').click();
    await pause(1200);
    await dialog.getByRole('button', { name: 'Test connection' }).click();
    await expect(dialog.getByTestId('connection-result')).toHaveAttribute('data-state', 'success');
    await pause(1500);
    await dialog.getByLabel('Password', { exact: true }).press('Enter');
    await expect(dialog).toBeHidden();
    await connectAndExpand(page, DEV);
    await pause(1200);

    // Explore and inspect.
    await expandNode(page, testEnv.database);
    await pause(600);
    await expandNode(page, 'Tables');
    await pause(900);
    await node(page, 'sales.Orders').dblclick();
    const inspector = page.getByTestId('schema-inspector');
    await expect(inspector.getByTestId('inspector-columns')).toBeVisible();
    await pause(1800);
    await inspector.getByTestId('inspector-tab-indexes').click();
    await pause(1500);
    await page.keyboard.press('Escape');
    await pause(500);

    // Select top 1000 → results.
    await node(page, 'sales.Orders').click({ button: 'right' });
    await pause(700);
    await page.getByTestId('explorer-menu').getByRole('menuitem', { name: 'Select top 1000 rows' }).click();
    await expect(page.getByTestId('results-panel')).toHaveAttribute('data-status', 'completed', { timeout: 30_000 });
    await pause(2000);

    // Export CSV.
    await page.getByTestId('export-menu').click();
    await pause(800);
    await page.getByRole('menuitem', { name: /Export current result set to CSV/ }).click();
    await pause(900);
    await stubSaveDialog(demo, join(demoOut, 'orders.csv'));
    await page.getByTestId('csv-options').getByRole('button', { name: 'Choose file…' }).click();
    await expect(page.getByTestId('export-toast').last()).toContainText('Exported');
    await pause(1800);

    // Second tab on master; the first tab is unaffected.
    await page.getByRole('button', { name: 'New query' }).click();
    await pause(500);
    await chooseDatabase(page, 'master');
    await runSqlPasted(demo, 'SELECT DB_NAME() AS current_database;');
    await pause(1500);
    await tabs(page).nth(1).click();
    await pause(1500);

    // Cancel a long-running query, then run something fast on the same tab.
    await page.getByRole('button', { name: 'New query' }).click();
    await pause(400);
    await chooseDatabase(page, testEnv.database);
    await pasteEditorText(demo, 'EXEC dbo.usp_Slow 30;');
    await pause(700);
    await page.keyboard.press('Meta+Enter');
    await expect(page.getByTestId('execution-state')).toContainText('Executing');
    await pause(2500);
    await page.getByTestId('stop-button').click();
    await expect(page.getByTestId('results-panel')).toHaveAttribute('data-status', 'cancelled', { timeout: 8000 });
    await pause(1500);
    await runSqlPasted(demo, 'SELECT 1 AS still_works;');
    await pause(1000);

    // A useful SQL Server error.
    await runSqlPasted(demo, 'SELECT * FROM dbo.OrdersArchive;');
    await expect(page.getByTestId('messages-tab')).toHaveAttribute('aria-selected', 'true');
    await pause(2000);
    await page.locator('[data-testid="message-line"][data-kind="error"]').click();
    await pause(1500);

    // History.
    await clickMenuItem(demo, 'Show Query History');
    await expect(page.getByTestId('history-row').first()).toBeVisible();
    await pause(1200);
    await page.getByTestId('history-row').nth(2).click();
    await pause(1000);
    await page.getByTestId('history-open').click();
    await pause(2500);
  } finally {
    await demo.electronApp.close().catch(() => undefined);
  }
  const dest = join(videoDir, 'sql-studio-demo.webm');
  await video!.saveAs(dest);
  await rm(raw, { recursive: true, force: true });
  expect((await stat(dest)).size).toBeGreaterThan(50_000);
  await rm(demoData, { recursive: true, force: true });
  await rm(demoOut, { recursive: true, force: true });
});
