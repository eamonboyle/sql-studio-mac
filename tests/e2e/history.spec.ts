/**
 * M6 query history through the real built app and the real test SQL Server (read-only queries).
 * History is opt-in: this spec turns it on through the real settings IPC.
 */
import { expect, test, type Page } from '@playwright/test';
import { config } from 'dotenv';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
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
test.setTimeout(180_000);

const TMP_ROOT = join(ROOT, 'artifacts/verification/tmp');
const SIZES = [
  [1280, 800],
  [1440, 900],
] as const;
let app: LaunchedApp | undefined;
let userDataDir: string;

test.beforeEach(async () => {
  await mkdir(TMP_ROOT, { recursive: true });
  userDataDir = await mkdtemp(join(TMP_ROOT, 'e2e-history-'));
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

async function shots(page: Page, name: string): Promise<void> {
  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    for (const [w, h] of SIZES) {
      await app!.setViewport(w, h);
      await page.waitForTimeout(200);
      await app!.screenshot(`${name}-${theme}-${w}x${h}`);
    }
  }
  await setTheme(page, 'dark');
  await app!.setViewport(1280, 800);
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

/** Clicks the real View > Show Query History menu item (same path as Cmd+Y). */
async function toggleHistory(target: LaunchedApp): Promise<void> {
  await target.electronApp.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()
      ?.items.find((i) => i.label === 'View')
      ?.submenu?.items.find((i) => i.label === 'Show Query History');
    if (!item) throw new Error('No Show Query History menu item');
    item.click();
  });
}

const rows = (page: Page) => page.getByTestId('history-row');

test('history is opt-in: off shows the explainer; on records, searches, reopens (never runs), deletes and clears', async () => {
  app = await launchApp({ userDataDir });
  await app.setViewport(1280, 800);
  const { page } = app;
  await setTheme(page, 'dark');

  // Off by default.
  await toggleHistory(app!);
  await expect(page.getByTestId('history-panel')).toBeVisible();
  await expect(page.getByText('History is off', { exact: true })).toBeVisible();
  await expect(page.getByText(/Turn it on in Settings to keep a searchable list/)).toBeVisible();
  await shots(page, 'm6-history-disabled');
  await page.getByRole('button', { name: 'Open settings' }).click();
  await expect(page.getByRole('dialog', { name: /settings/i })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Opt in and connect.
  await invoke(page, 'settings:update', { historyEnabled: true });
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
  await page.getByRole('radio', { name: 'Explorer' }).click();
  const connection = page
    .getByTestId('connection-row')
    .filter({ has: page.getByText('Local SQL Server', { exact: true }) });
  await connection.dblclick();
  await expect(connection).toHaveAttribute('data-connection-state', 'connected');
  if ((await connection.getAttribute('aria-expanded')) !== 'true') await connection.dblclick();
  await page.locator(`[data-testid="explorer-node"][aria-label="${env.database}"]`).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New query' }).click();
  await expect(page.getByTestId('sql-editor')).toBeVisible();

  await toggleHistory(app!);
  await expect(page.getByText('Queries you run will appear here.')).toBeVisible();
  await toggleHistory(app!);
  await runSql(page, "SELECT N'history-alpha' AS marker, 42 AS secret_value");
  await runSql(page, 'SELECT * FROM dbo.history_missing_table');
  await toggleHistory(app!);
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).nth(0)).toHaveAttribute('data-status', 'failed');
  await expect(rows(page).nth(1)).toContainText("SELECT N'history-alpha'");
  await expect(rows(page).nth(1)).toContainText('Local SQL Server');
  await expect(rows(page).nth(1)).toContainText(env.database);
  await rows(page).nth(1).click();
  await shots(page, 'm6-history');

  // History file holds SQL + metadata only, never result values (flushed within ~1s).
  await expect
    .poll(async () => readFile(join(userDataDir, 'history.json'), 'utf8').catch(() => ''), { timeout: 10_000 })
    .toContain('history-alpha');
  const file = await readFile(join(userDataDir, 'history.json'), 'utf8');
  expect(file).not.toMatch(/"rows"|"value"/);

  // Search + filter.
  await page.getByTestId('history-search').fill('ALPHA');
  await expect(rows(page)).toHaveCount(1);
  await page.getByTestId('history-search').fill('');
  await expect(rows(page)).toHaveCount(2);
  await page.getByRole('combobox', { name: 'Status' }).click();
  await page.getByRole('option', { name: 'Failed' }).click();
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole('combobox', { name: 'Status' }).click();
  await page.getByRole('option', { name: 'Any status' }).click();
  await expect(rows(page)).toHaveCount(2);

  // Reopen in a new tab: SQL + context, never executed.
  await rows(page).nth(1).click();
  await expect(page.getByTestId('history-preview')).toContainText('history-alpha');
  const tabCount = await page.getByTestId('query-tab').count();
  await page.getByTestId('history-open').click();
  await expect(page.getByTestId('query-tab')).toHaveCount(tabCount + 1);
  await expect(page.getByTestId('sql-editor').locator('.view-lines')).toContainText('history-alpha');
  await expect(page.getByTestId('results-panel')).not.toHaveAttribute(
    'data-status',
    /^(running|completed|failed|cancelled)$/,
  );
  await page.waitForTimeout(1500);
  await expect(rows(page)).toHaveCount(2);

  // Double-click opens too.
  await rows(page).nth(0).dblclick();
  await expect(page.getByTestId('query-tab')).toHaveCount(tabCount + 2);
  await expect(page.getByTestId('sql-editor').locator('.view-lines')).toContainText('history_missing_table');

  // Delete one, then clear all behind a confirmation.
  await rows(page).nth(0).click();
  await page.getByTestId('history-delete').click();
  await expect(rows(page)).toHaveCount(1);
  await page.getByTestId('history-clear-open').click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(rows(page)).toHaveCount(1);
  await page.getByTestId('history-clear-open').click();
  await page.getByTestId('history-clear-confirm').click();
  await expect(page.getByText('Queries you run will appear here.')).toBeVisible();

  // Turning history off stops recording.
  await invoke(page, 'settings:update', { historyEnabled: false });
  await toggleHistory(app!);
  await runSql(page, 'SELECT 7 AS not_recorded');
  await page.waitForTimeout(1500);
  const list = await invoke<{ total: number }>(page, 'history:list', { limit: 10 });
  expect(list.total).toBe(0);
  expect(app.externalRequests).toEqual([]);
});
