/**
 * Product screenshots: 20 polished scenes of the real app at 1440×900 into screenshots/NN-scene-theme.png
 * (dark for every scene, light for the key ones). Not part of the normal e2e run: `corepack pnpm screenshots`.
 *
 * Redaction: the app only ever connects as the `sqlstudio_screens` login (DENY VIEW ANY DATABASE, owns the test
 * database), so other databases on a shared server are never listed. As a hard guard, every database name on the
 * server except the system ones and sqlstudio_test* is read up front (read-only, as the test admin login) and each
 * screenshot fails if any of them appears in the window title, the visible text or an input value.
 * Only sqlstudio_test data is queried and nothing is written to it.
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdir, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { close, connect, loadTestEnv, scalarQuery } from '../../scripts/db/common';
import { ROOT, launchApp, setTheme, type LaunchedApp } from './helpers/app';
import {
  clickMenuItem,
  connectAndExpand,
  connectionRow,
  dbConfigured,
  editorLines,
  expandNode,
  node,
  openSettings,
  pasteEditorText,
  runSqlPasted,
  saveProfile,
  testEnv,
} from './helpers/workflow';

const screens = {
  user: process.env.SQLSTUDIO_SCREENS_USER || 'sqlstudio_screens',
  password: process.env.SQLSTUDIO_SCREENS_PASSWORD ?? '',
};

test.skip(!process.env.SQLSTUDIO_SCREENSHOTS, 'Product screenshots only run via `corepack pnpm screenshots`');
test.skip(!dbConfigured || !screens.password, 'Needs .env.test.local with SQLSTUDIO_SCREENS_PASSWORD (db:setup)');
test.setTimeout(300_000);

const OUT_DIR = join(ROOT, 'screenshots');
const DEV = 'Local development';
const PROD = 'Orders (production)';
const ALLOWED_DATABASES = ['master', 'model', 'msdb', 'tempdb'];

let app: LaunchedApp;
let forbidden: string[] = [];
const written: string[] = [];

/** Every database on the server that must never appear in a screenshot (read-only query as the admin login). */
async function forbiddenDatabaseNames(): Promise<string[]> {
  const conn = await connect(loadTestEnv(), 'master');
  try {
    const names = String(
      (await scalarQuery(conn, 'SELECT STRING_AGG(CAST(name AS nvarchar(max)), NCHAR(10)) FROM sys.databases')) ?? '',
    ).split('\n');
    return names.filter(
      (n) => n && !ALLOWED_DATABASES.includes(n.toLowerCase()) && !n.toLowerCase().startsWith('sqlstudio_test'),
    );
  } finally {
    await close(conn);
  }
}

async function assertNoForbiddenNames(): Promise<void> {
  const pageText = await app.page.evaluate(() =>
    [
      document.title,
      document.body.innerText,
      ...[...document.querySelectorAll('input, textarea')].map((el) => (el as HTMLInputElement).value),
    ].join('\n'),
  );
  const windowTitles = await app.electronApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .map((w) => w.getTitle())
      .join('\n'),
  );
  const haystack = `${windowTitles}\n${pageText}`.toLowerCase();
  const leaked = forbidden.filter((name) => haystack.includes(name.toLowerCase()));
  expect(leaked, 'A non-test database name is visible in the window').toEqual([]);
}

async function settle(page: Page): Promise<void> {
  await page.mouse.move(720, 2);
  await page.waitForTimeout(300);
  await page.evaluate(() =>
    document.fonts.ready.then(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))),
    ),
  );
}

interface ShotOptions {
  /** Also capture the light theme. */
  light?: boolean;
  /** Re-establishes transient UI (open menus) after a theme switch. */
  prepare?: () => Promise<void>;
}

async function shot(nn: number, scene: string, options: ShotOptions = {}): Promise<void> {
  const { page } = app;
  for (const theme of options.light ? (['dark', 'light'] as const) : (['dark'] as const)) {
    await setTheme(page, theme);
    await options.prepare?.();
    await settle(page);
    await assertNoForbiddenNames();
    const path = join(OUT_DIR, `${String(nn).padStart(2, '0')}-${scene}-${theme}.png`);
    await page.screenshot({ path, scale: 'css' });
    written.push(path);
  }
  if (options.light) {
    await setTheme(page, 'dark');
    await options.prepare?.();
  }
}

const tabs = (page: Page) => page.getByTestId('query-tab');
const grid = (page: Page) => page.getByTestId('results-grid');
const cell = (page: Page, r: number, c: number) => grid(page).locator(`[data-cell][data-r="${r}"][data-c="${c}"]`);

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

/** Opens a query tab on the test database from the explorer, names it and pastes (optionally runs) `sql`. */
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

/** Closes a tab without saving (middle click, then "Don't save"). */
async function closeTab(page: Page, title: string): Promise<void> {
  const count = await tabs(page).count();
  await tabs(page).filter({ hasText: title }).click({ button: 'middle' });
  const prompt = page.getByTestId('unsaved-prompt');
  if (await prompt.isVisible().catch(() => false)) await prompt.getByRole('button', { name: 'Don’t save' }).click();
  await expect(tabs(page)).toHaveCount(count - 1);
}

/** Puts the editor caret at the very start (no caret mid-word, scrolled to the top). */
async function caretToStart(page: Page): Promise<void> {
  await editorLines(page).click();
  await page.keyboard.press('Meta+ArrowUp');
}

const REVENUE_SQL = `-- Open order revenue by customer, for the weekly sales review
WITH open_orders AS (
    SELECT o.OrderId, o.CustomerId, o.OrderDate
    FROM sales.Orders AS o
    WHERE o.Status = 'Open'
      AND o.OrderDate >= '2024-01-01'
)
SELECT c.FullName,
       c.Country,
       oo.OrderId,
       oo.OrderDate,
       SUM(l.LineTotal) AS OrderTotal,
       N'Ready to ship – priority' AS Note
FROM open_orders AS oo
INNER JOIN sales.Customers AS c ON c.CustomerId = oo.CustomerId
LEFT JOIN sales.OrderLines AS l ON l.OrderId = oo.OrderId
GROUP BY c.FullName, c.Country, oo.OrderId, oo.OrderDate
HAVING COUNT(*) >= 1
ORDER BY OrderTotal DESC;`;

const CUSTOMER_ORDERS_SQL = `-- Every customer with their orders (customers without orders included)
SELECT c.FirstName, c.LastName, c.Email, c.Country, c.CreditLimit,
       o.OrderId, o.OrderDate, o.Status, o.ShippedAt
FROM sales.Customers AS c
LEFT JOIN sales.Orders AS o ON o.CustomerId = c.CustomerId
ORDER BY c.CustomerId, o.OrderDate;`;

const DOCUMENT_SQL = `-- Type samples as JSON documents
SELECT s.Id, s.Label,
       (SELECT s.Id AS id, s.Label AS label, s.c_nvarchar AS greeting, s.c_decimal AS amount,
               s.c_datetimeoffset AS capturedAt, s.c_uniqueidentifier AS reference,
               JSON_QUERY(s.c_json) AS payload
        FOR JSON PATH, WITHOUT_ARRAY_WRAPPER) AS Document
FROM dbo.TypeSamples AS s
WHERE s.c_json IS NOT NULL
ORDER BY s.Id;`;

test.beforeAll(async () => {
  forbidden = await forbiddenDatabaseNames();
  console.log(`Redaction guard: ${forbidden.length} database name(s) forbidden in screenshots.`);
  await mkdir(OUT_DIR, { recursive: true });
  for (const file of await readdir(OUT_DIR)) if (file.endsWith('.png')) await unlink(join(OUT_DIR, file));
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
});

test('captures the product screenshots', async () => {
  app = await launchApp();
  const { page } = app;
  await app.setViewport(1440, 900);
  await setTheme(page, 'dark');

  // 01. Welcome / empty state.
  await shot(1, 'welcome');

  // 02. New connection dialog (neutral values; never saved).
  await page.getByTestId('explorer').getByRole('button', { name: 'New connection' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New connection' });
  await dialog.getByLabel('Name', { exact: true }).fill(DEV);
  await dialog.getByRole('radio', { name: 'Development' }).click();
  await dialog.getByLabel('Server', { exact: true }).fill('localhost');
  await dialog.getByLabel('Port', { exact: true }).fill('1433');
  await dialog.getByLabel('Username', { exact: true }).fill('app_dev');
  await dialog.getByLabel('Password', { exact: true }).fill('example-password');
  await expect(dialog.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'password');
  await dialog.getByLabel('Name', { exact: true }).focus();
  await shot(2, 'new-connection-dialog');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // Query history is opt-in: turn it on through Settings before running anything.
  const settings = await openSettings(app, 'privacy');
  const keepHistory = settings.getByRole('switch', { name: 'Keep query history' });
  if ((await keepHistory.getAttribute('aria-checked')) !== 'true') await keepHistory.click();
  await expect(keepHistory).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();

  // Both profiles use the redaction login; production is only used for its indicators.
  const profile = { server: 'localhost', username: screens.user, rememberPassword: true };
  await saveProfile(page, { ...profile, name: DEV, environment: 'development' }, screens.password);
  await saveProfile(page, { ...profile, name: PROD, environment: 'production' }, screens.password);
  await page.evaluate(async () => {
    const res = await window.sqlStudio.invoke('workspace:setLayout', {
      explorerWidth: 260,
      explorerCollapsed: false,
      editorRatio: 0.55,
      maximized: 'none',
      inspectorRatio: 0.45,
    });
    if (!res.ok) throw new Error(res.error.message);
  });
  await page.reload();
  await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]');
  await app.setViewport(1440, 900);

  // 03. Connected explorer, with a real query in the editor.
  await connectAndExpand(page, DEV);
  await expect(node(page, testEnv.database)).toBeVisible();
  await expect(node(page, 'System databases')).toBeVisible();
  await chooseConnection(page, DEV);
  await chooseDatabase(page, testEnv.database);
  await pasteEditorText(app, REVENUE_SQL);
  await renameActiveTab(page, 'Open order revenue');
  await caretToStart(page);
  await shot(3, 'connected-explorer', { light: true });

  // 04. Expanded hierarchy: sqlstudio_test → Tables → sales.Orders → Columns / Keys / Indexes.
  await expandNode(page, testEnv.database);
  await expandNode(page, 'Tables');
  await expandNode(page, 'sales.Orders');
  await expandNode(page, 'Columns');
  await expandNode(page, 'Keys');
  await expandNode(page, 'Indexes');
  // Scroll the explorer down to the object folders, stopping above the next connection row. The explorer
  // snaps whole rows to the top edge, so the bottom row reads as "more below".
  await page.getByTestId('explorer').evaluate((el) => {
    const scroller = el.querySelector<HTMLElement>('.overflow-auto')!;
    scroller.scrollTop = scroller.scrollHeight;
    const rows = el.querySelectorAll('[data-testid="connection-row"]');
    const next = rows[rows.length - 1]!.getBoundingClientRect();
    const overlap = scroller.getBoundingClientRect().bottom - next.top;
    if (overlap > 0) scroller.scrollTop -= overlap;
  });
  await shot(4, 'expanded-hierarchy');

  // 05. Schema inspector on sales.Orders (columns), docked beside the editor.
  await node(page, 'sales.Orders').dblclick();
  const inspector = page.getByTestId('schema-inspector');
  await expect(inspector.getByTestId('inspector-columns').locator('tbody tr')).toHaveCount(6);
  await shot(5, 'schema-inspector', { light: true });
  await page.keyboard.press('Escape');
  await expect(inspector).toBeHidden();

  // 06. Stored procedure definition.
  await node(page, 'Tables').getByTestId('explorer-chevron').click();
  await expandNode(page, 'Stored procedures');
  await node(page, 'dbo.usp_WithParams').dblclick();
  await expect(inspector.getByTestId('inspector-definition-editor').locator('.view-lines')).toContainText(
    'CREATE PROCEDURE',
  );
  await shot(6, 'stored-procedure-definition');
  await page.keyboard.press('Escape');
  await expect(inspector).toBeHidden();

  // 07. Editor with realistic T-SQL (run, so the results pane is populated too).
  const results = page.getByTestId('results-panel');
  await caretToStart(page);
  await page.keyboard.press('Meta+Enter');
  await expect(results).toHaveAttribute('data-status', 'completed', { timeout: 30_000 });
  await expect(page.getByTestId('result-tab')).toHaveText([/^Results \(\d+ rows?\)$/]);
  await caretToStart(page);
  await shot(7, 'editor', { light: true });

  // 08. Multiple tabs with meaningful titles.
  await newQueryTab(page, 'Customer orders', CUSTOMER_ORDERS_SQL, true);
  await newQueryTab(
    page,
    'Stock check',
    '-- Most expensive products first\nSELECT TOP (10) ProductId, Sku, Name, UnitPrice, Discontinued\nFROM dbo.Products\nORDER BY UnitPrice DESC;',
    true,
  );
  await newQueryTab(
    page,
    'Order line items',
    '-- Line items with product names\nSELECT l.OrderId, l.LineNumber, p.Name AS Product, l.Quantity, l.UnitPrice, l.LineTotal\nFROM sales.OrderLines AS l\nJOIN dbo.Products AS p ON p.ProductId = l.ProductId\nORDER BY l.OrderId, l.LineNumber;',
    true,
  );
  await caretToStart(page);
  await shot(8, 'multiple-tabs');

  // 09. Query results: NULLs and the Unicode customer.
  await tabs(page).filter({ hasText: 'Customer orders' }).click();
  await expect(page.getByTestId('result-tab')).toHaveText([/^Results \(6 rows\)$/]);
  await expect(grid(page)).toContainText('李雷');
  await expect(grid(page)).toContainText('NULL');
  await caretToStart(page);
  await shot(9, 'query-results', { light: true });

  // 10. Multiple result sets.
  await newQueryTab(page, 'Order report', '-- Summary, exceptions and totals\nEXEC dbo.usp_MultiResult;', true);
  await expect(page.getByTestId('result-tab')).toHaveCount(3);
  await caretToStart(page);
  await shot(10, 'multiple-result-sets');

  // 11. SQL error in Messages (Msg 208).
  await newQueryTab(
    page,
    'Archive check',
    "-- Open orders that were moved to the archive\nPRINT N'Checking archived orders…';\nSELECT a.OrderId, a.ArchivedAt\nFROM sales.OrderArchive AS a\nWHERE a.Status = 'Open';",
    true,
  );
  await expect(page.getByTestId('messages-tab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[data-testid="message-line"][data-kind="error"]')).toContainText('Msg 208');
  await caretToStart(page);
  await shot(11, 'sql-error', { light: true });

  // 12. Large result set with the preview-limit banner.
  await newQueryTab(
    page,
    'Big table',
    '-- Full scan of the event log table\nSELECT *\nFROM dbo.BigTable\nORDER BY Id;',
    true,
  );
  await expect(page.getByTestId('truncation-banner')).toBeVisible();
  await caretToStart(page);
  await shot(12, 'large-result-set');

  // 13. Export menu open on the customer orders results.
  await tabs(page).filter({ hasText: 'Customer orders' }).click();
  await caretToStart(page);
  await shot(13, 'export-menu', {
    prepare: async () => {
      if (!(await page.getByRole('menu').isVisible())) await page.getByTestId('export-menu').click();
      await expect(page.getByRole('menuitem', { name: /Export current result set to CSV/ })).toBeVisible();
    },
  });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();

  // 14. Query history (every query above was recorded).
  await clickMenuItem(app, 'Show Query History');
  await expect(page.getByTestId('history-row')).toHaveCount(7);
  await page.getByTestId('history-row').nth(5).click();
  await shot(14, 'query-history');
  await page.getByRole('radio', { name: 'Explorer' }).click();

  for (const title of ['Stock check', 'Order line items', 'Big table', 'Archive check']) await closeTab(page, title);

  // 15. Settings (appearance).
  await openSettings(app, 'appearance');
  await shot(15, 'settings');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings-dialog')).toBeHidden();

  // 18. Autocomplete after an alias.
  await newQueryTab(
    page,
    'Shipping queue',
    "-- Orders waiting to ship\nSELECT o.OrderId, \nFROM sales.Orders AS o\nWHERE o.Status = 'Open';",
  );
  await caretToStart(page);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  await page.keyboard.type('o.');
  const suggest = page.locator('.suggest-widget');
  await expect(suggest).toBeVisible();
  await expect(suggest).toContainText('OrderDate');
  await expect(suggest).toContainText('ShippedAt');
  await shot(18, 'autocomplete');
  await page.keyboard.press('Escape');

  // 19. Value inspector: a formatted JSON document built from dbo.TypeSamples.
  await newQueryTab(page, 'Type samples', DOCUMENT_SQL, true);
  await caretToStart(page);
  await cell(page, 0, 2).dblclick();
  const valueInspector = page.getByTestId('value-inspector');
  await expect(valueInspector.getByTestId('value-inspector-editor').locator('.view-lines')).toContainText('"payload"');
  await shot(19, 'value-inspector');
  await page.keyboard.press('Escape');
  await expect(valueInspector).toBeHidden();

  // 17. Production run confirmation.
  const prod = connectionRow(page, PROD);
  await prod.dblclick();
  await expect(prod).toHaveAttribute('data-connection-state', 'connected');
  await page.getByRole('button', { name: 'New query' }).click();
  await chooseConnection(page, PROD);
  await chooseDatabase(page, testEnv.database);
  await renameActiveTab(page, 'Orders awaiting shipment');
  await pasteEditorText(
    app,
    "-- Orders awaiting shipment\nSELECT o.OrderId, o.CustomerId, o.OrderDate, o.Status\nFROM sales.Orders AS o\nWHERE o.Status = 'Open'\nORDER BY o.OrderDate;",
  );
  await expect(page.getByTestId('run-button')).toHaveText('Run on production');
  await page.keyboard.press('Meta+Enter');
  const confirm = page.getByTestId('production-prompt');
  await expect(confirm).toBeVisible();
  await shot(17, 'production-confirmation');
  await confirm.getByRole('button', { name: 'Run on production' }).click();
  await expect(results).toHaveAttribute('data-status', 'completed', { timeout: 30_000 });

  // 16. Production indicators: run button, hatched band, status bar.
  await caretToStart(page);
  await shot(16, 'production-indicators');

  // 20. Keyboard shortcuts, over the customer orders tab.
  await tabs(page).filter({ hasText: 'Customer orders' }).click();
  await caretToStart(page);
  await clickMenuItem(app, 'Keyboard Shortcuts');
  await expect(page.getByTestId('shortcuts-dialog')).toBeVisible();
  await shot(20, 'keyboard-shortcuts');
  await page.keyboard.press('Escape');

  expect(app.externalRequests).toEqual([]);
  expect(written).toHaveLength(25);
});
