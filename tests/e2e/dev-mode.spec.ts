// Dev-mode (React development build + StrictMode) checks for lifecycle bugs the production build hides.
import { expect, test } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchApp, type LaunchedApp } from './helpers/app';
import { startDevRenderer, type DevRenderer } from './helpers/devRenderer';

let dev: DevRenderer;
let app: LaunchedApp | undefined;
let dir: string;

test.beforeAll(async () => {
  dev = await startDevRenderer();
});
test.afterAll(async () => {
  await dev?.close();
});
test.beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sqlstudio-dev-'));
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

const launch = () => launchApp({ userDataDir: dir, keepUserData: true, env: { ELECTRON_RENDERER_URL: dev.url } });

async function menu(a: LaunchedApp, top: string, label: string): Promise<void> {
  await a.electronApp.evaluate(
    ({ Menu }, [topLabel, itemLabel]) => {
      const sub = Menu.getApplicationMenu()?.items.find((i) => i.label === topLabel)?.submenu;
      const item = sub?.items.find((i) => i.label === itemLabel);
      if (!item) throw new Error(`No menu item ${topLabel} > ${itemLabel}`);
      item.click();
    },
    [top, label] as const,
  );
}

test('restored tabs appear once and closing them all leaves an empty strip', async () => {
  app = await launch();
  await menu(app, 'File', 'New Query');
  await expect(app.page.getByTestId('query-tab')).toHaveCount(2);
  await app.page.waitForTimeout(1200); // debounced workspace write
  await app.close();

  app = await launch();
  const tabs = app.page.getByTestId('query-tab');
  await expect(tabs).toHaveCount(2);
  await app.page.waitForTimeout(500); // a second (StrictMode) restore would land here
  await expect(tabs).toHaveCount(2);
  for (let i = 0; i < 2; i++) {
    await menu(app, 'File', 'Close Tab');
    await expect(tabs).toHaveCount(1 - i);
  }
  await expect(app.page.getByText('No open queries')).toBeVisible();
});

test('StrictMode bootstrap (subscriptions, export toast root) logs no React errors', async () => {
  app = await launch();
  await app.page.waitForTimeout(500);
  // startExports() unmounted its toast root synchronously inside the StrictMode effect cleanup.
  expect(app.consoleErrors.filter((e) => /unmount a root/i.test(e))).toEqual([]);
});

test('reloading the window (Cmd+R in dev) cancels its running query so the tab can run again', async () => {
  const w = await import('./helpers/workflow');
  test.skip(!w.dbConfigured, 'No test SQL Server configured');
  app = await launch();
  const { page } = app;
  await w.saveProfile(page, { name: 'Local SQL Server', environment: 'development', rememberPassword: true });
  await page.reload();
  await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]');
  await w.connectAndExpand(page, 'Local SQL Server');
  await w.newQueryOnDatabase(page);
  const panel = page.getByTestId('results-panel');
  await w.setEditorText(page, "WAITFOR DELAY '00:01:00'");
  await page.keyboard.press('Meta+Enter');
  await expect(panel).toHaveAttribute('data-status', 'executing');
  await page.waitForTimeout(1200); // debounced workspace write keeps the tab (and its id) across the reload
  await page.reload();
  await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]');
  await w.connectAndExpand(page, 'Local SQL Server');
  await expect(page.getByTestId('sql-editor')).toBeVisible();
  // Before the fix: "A query is already running in this tab" for up to a minute, with no way to cancel it.
  await w.runSql(page, 'SELECT 1 AS one', 15_000);
  await expect(panel).toHaveAttribute('data-status', 'completed');
});
