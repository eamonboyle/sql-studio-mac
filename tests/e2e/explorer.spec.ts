/**
 * M3 database explorer + schema inspector through the real built app and the real test SQL Server
 * (sqlstudio_test). Read-only: scripts are opened in tabs, never executed (except Select top N).
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { config } from 'dotenv';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, ROOT, setTheme, type LaunchedApp } from './helpers/app';
import { newQueryOnDatabase, runSql, setEditorText } from './helpers/workflow';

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

const TMP_ROOT = join(ROOT, 'artifacts/verification/tmp');
let app: LaunchedApp | undefined;
let userDataDir: string;

test.beforeEach(async () => {
  await mkdir(TMP_ROOT, { recursive: true });
  userDataDir = await mkdtemp(join(TMP_ROOT, 'e2e-explorer-'));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(userDataDir, { recursive: true, force: true });
});

async function invoke<T>(page: Page, channel: string, input?: unknown): Promise<T> {
  const res = await page.evaluate(([c, i]) => window.sqlStudio.invoke(c as never, i), [channel, input] as const);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value as T;
}

/** Saves a development profile with a remembered password, reloads and connects through the UI. */
async function connectedApp(): Promise<{ app: LaunchedApp; page: Page; connection: Locator }> {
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
  await connection.dblclick(); // expand
  await expect(connection).toHaveAttribute('aria-expanded', 'true');
  return { app, page, connection };
}

const node = (page: Page, label: string) => page.locator(`[data-testid="explorer-node"][aria-label="${label}"]`);

async function expand(page: Page, label: string) {
  const n = node(page, label);
  if ((await n.getAttribute('aria-expanded')) !== 'true') await n.getByTestId('explorer-chevron').click();
  await expect(n).toHaveAttribute('aria-expanded', 'true');
}

test('browses databases, tables and columns; inspects a table and procedure definitions', async () => {
  const { page } = await connectedApp();
  const tree = page.getByTestId('database-tree');
  await expect(node(page, env.database)).toBeVisible();
  await expect(node(page, 'System databases')).toBeVisible();
  await expect(node(page, 'Databases').getByTestId('explorer-count')).toHaveText(/\d+/);
  await page.mouse.move(0, 0);
  await app!.screenshot('m3-explorer-connected');

  await expand(page, env.database);
  await expand(page, 'Tables');
  await expect(node(page, 'Tables').getByTestId('explorer-count')).toHaveText('15');
  await expect(node(page, 'weird schema.select')).toBeVisible();
  await expect(node(page, 'dbo.weird]name')).toBeVisible();
  await expand(page, 'sales.Orders');
  await expand(page, 'Columns');
  await expect(node(page, 'OrderId')).toContainText('PK, int, not null');
  await expect(node(page, 'CustomerId')).toContainText('FK, int, not null');
  await node(page, 'OrderId').click();
  // Keyboard: Down moves the selection, Left goes to the parent folder.
  await page.keyboard.press('ArrowDown');
  await expect(node(page, 'CustomerId')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(node(page, 'Columns')).toBeFocused();
  await expect(node(page, 'Columns')).toHaveAttribute('aria-selected', 'true');
  await page.mouse.move(0, 0);
  await app!.screenshot('m3-explorer-expanded');
  // Re-expanding a loaded node doesn't wait for (or show) a loading row.
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowRight');
  await expect(node(page, 'OrderId')).toBeVisible();
  await expect(tree.locator('[data-kind="status-loading"]')).toHaveCount(0);

  // Inspector: double-click a table.
  await node(page, 'sales.Orders').dblclick();
  const inspector = page.getByTestId('schema-inspector');
  await expect(inspector).toBeVisible();
  await expect(inspector.getByTestId('inspector-title')).toHaveText('sales.Orders');
  const columns = inspector.getByTestId('inspector-columns');
  await expect(columns.locator('tbody tr')).toHaveCount(6);
  await expect(columns.locator('tbody tr').first()).toContainText('OrderId');
  await expect(columns.locator('tbody tr').first()).toContainText('1, 1');
  await expect(columns.getByTestId('inspector-fk-ref')).toHaveAttribute(
    'aria-label',
    /\[sales\]\.\[Customers\]\.CustomerId/,
  );
  await expect(columns).toContainText("('Open')");
  await app!.screenshot('m3-inspector-table');
  await inspector.getByTestId('inspector-tab-indexes').click();
  await expect(inspector.getByTestId('inspector-indexes')).toContainText('IX_Orders_Open');
  await expect(inspector.getByTestId('inspector-indexes')).toContainText("([Status]='Open')");
  await app!.screenshot('m3-inspector-indexes');
  await page.keyboard.press('Escape');
  await expect(inspector).toBeHidden();

  // Procedure definition (read-only Monaco) and an encrypted one.
  await expand(page, 'Stored procedures');
  await node(page, 'dbo.usp_WithParams').dblclick();
  await expect(inspector.getByTestId('inspector-tab-definition')).toHaveAttribute('data-state', 'active');
  const definition = inspector.getByTestId('inspector-definition-editor');
  await expect(definition.locator('.view-lines')).toContainText('CREATE PROCEDURE dbo.usp_WithParams');
  await expect(inspector.getByRole('button', { name: 'Open in editor' })).toBeVisible();
  await page.waitForTimeout(150);
  await app!.screenshot('m3-inspector-proc-definition');
  await inspector.getByTestId('inspector-tab-parameters').click();
  await expect(inspector.getByTestId('inspector-parameters')).toContainText("N'default'");
  await expect(inspector.getByTestId('inspector-parameters')).toContainText('input/output');

  await node(page, 'dbo.usp_Encrypted').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'View definition' }).click();
  await expect(inspector.getByTestId('inspector-definition-unavailable')).toHaveText(
    "The definition of [dbo].[usp_Encrypted] is encrypted, so SQL Server can't return it.",
  );
  await page.keyboard.press('Escape');
  await expect(inspector).toBeHidden();

  // 1440×900.
  await app!.setViewport(1440, 900);
  await node(page, 'sales.Orders').dblclick();
  await expect(inspector.getByTestId('inspector-columns')).toBeVisible();
  await app!.screenshot('m3-inspector-table-1440');
  await page.keyboard.press('Escape');
  expect(app!.consoleErrors).toEqual([]);
});

test('context menus script into editor tabs, copy names, and the filter searches a database', async () => {
  const { page, electronApp } = await connectedApp().then((r) => ({ ...r, electronApp: r.app.electronApp }));
  await expand(page, env.database);
  await expand(page, 'Tables');

  await node(page, 'sales.Orders').click({ button: 'right' });
  const menu = page.getByTestId('explorer-menu');
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Select top 1000 rows',
    'Select top 100 rows',
    'View columns',
    'View indexes',
    'Script as SELECT',
    'Script as INSERT',
    'Script as UPDATE',
    'Copy name',
    'Copy qualified name',
  ]);
  await app!.screenshot('m3-context-menu');
  await menu.getByRole('menuitem', { name: 'Copy qualified name' }).click();
  await expect.poll(() => electronApp.evaluate(({ clipboard }) => clipboard.readText())).toBe('[sales].[Orders]');

  const tabsBefore = await page.getByRole('tab').count();
  await node(page, 'dbo.weird]name').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Script as SELECT' }).click();
  await expect(page.getByRole('tab')).toHaveCount(tabsBefore + 1);
  await expect(page.getByTestId('sql-editor').locator('.view-lines')).toContainText('FROM [dbo].[weird]]name]');

  await node(page, 'sales.OrderLines').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Script as UPDATE' }).click();
  await expect(page.getByTestId('sql-editor').locator('.view-lines')).toContainText('UPDATE [sales].[OrderLines]');
  await expect(page.getByTestId('sql-editor').locator('.view-lines')).toContainText('[OrderId] = <OrderId, int, >');

  await node(page, env.database).click({ button: 'right' });
  await expect(page.getByTestId('explorer-menu').getByRole('menuitem')).toHaveText([
    'New query',
    'Refresh',
    'Copy name',
  ]);
  await page.keyboard.press('Escape');

  // Filter the selected database.
  await node(page, env.database).click();
  const filter = page.getByTestId('explorer-filter');
  await expect(filter).toHaveAttribute('placeholder', `Filter objects in ${env.database}`);
  await filter.fill('order');
  await expect(node(page, 'sales.Orders')).toBeVisible();
  await expect(node(page, 'Tables')).toHaveCount(0);
  await expect(node(page, 'dbo.fn_OrderTotal')).toBeVisible();
  await expect(node(page, 'dbo.usp_WithParams')).toHaveCount(0);
  await page.mouse.move(0, 0);
  await app!.screenshot('m3-explorer-search');
  await filter.fill('weird]');
  await expect(node(page, 'dbo.weird]name')).toBeVisible();
  await expect(page.getByTestId('database-tree').locator('[data-kind="table"]')).toHaveCount(1);
  await filter.press('Escape');
  await expect(filter).toHaveValue('');
  await expect(node(page, 'Tables')).toBeVisible();
  expect(app!.consoleErrors).toEqual([]);
});

test('a filtered database stays collapsed when collapsed by double-click', async () => {
  const { page } = await connectedApp();
  await expand(page, env.database);
  await node(page, env.database).click();
  await page.getByTestId('explorer-filter').fill('order');
  await expect(node(page, 'sales.Orders')).toBeVisible();
  await node(page, env.database).dblclick();
  await expect(node(page, env.database)).toHaveAttribute('aria-expanded', 'false');
  await page.waitForTimeout(500); // the filter's debounce used to re-expand it here
  await expect(node(page, env.database)).toHaveAttribute('aria-expanded', 'false');
  await expect(node(page, 'sales.Orders')).toHaveCount(0);
});

test('the inspector closes when its connection is disconnected', async () => {
  const { page, connection } = await connectedApp();
  await expand(page, env.database);
  await expand(page, 'Tables');
  await node(page, 'sales.Orders').dblclick();
  await expect(page.getByTestId('inspector-columns')).toBeVisible();
  await connection.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Disconnect' }).click();
  await expect(connection).toHaveAttribute('data-connection-state', 'disconnected');
  await expect(page.getByTestId('schema-inspector')).toHaveCount(0);
});

test('refreshing the database refreshes the open inspector', async () => {
  const { page } = await connectedApp();
  const table = 'dbo.zz_inspector_refresh';
  await expand(page, env.database);
  await newQueryOnDatabase(page);
  await runSql(page, `DROP TABLE IF EXISTS ${table}; CREATE TABLE ${table} (a int);`);
  try {
    await expand(page, 'Tables');
    await node(page, table).dblclick();
    const columns = page.getByTestId('inspector-columns');
    await expect(columns).toContainText('a');
    await expect(page.getByTestId('inspector-tab-columns')).toContainText('1');
    await runSql(page, `ALTER TABLE ${table} ADD added_later int;`);
    await node(page, env.database).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Refresh' }).click();
    await expect(columns).toContainText('added_later');
    await node(page, table).dblclick();
    await expect(page.getByTestId('inspector-tab-columns')).toContainText('2');
  } finally {
    await runSql(page, `DROP TABLE IF EXISTS ${table};`);
  }
});

test('refreshing the database makes new tables available to autocomplete', async () => {
  const { page } = await connectedApp();
  const table = 'zz_autocomplete_refresh';
  await expand(page, env.database);
  await newQueryOnDatabase(page);
  const suggest = page.locator('.suggest-widget');
  const suggestFor = async (prefix: string) => {
    await setEditorText(page, `SELECT * FROM dbo.${prefix}`);
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.press('End');
    await page.keyboard.press('Control+Space');
  };
  // Warm the completion cache before the table exists.
  await suggestFor('Big');
  await expect(suggest).toContainText('BigTable');
  await page.keyboard.press('Escape');
  await runSql(page, `DROP TABLE IF EXISTS dbo.${table}; CREATE TABLE dbo.${table} (a int);`);
  try {
    await node(page, env.database).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Refresh' }).click();
    await suggestFor('zz_auto');
    await expect(suggest).toContainText(table);
    await page.keyboard.press('Escape');
  } finally {
    await runSql(page, `DROP TABLE IF EXISTS dbo.${table};`);
  }
});
