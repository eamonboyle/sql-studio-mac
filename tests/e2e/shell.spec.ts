/**
 * M1 shell smoke: chrome renders, Monaco is bundled locally, themes switch, layout persists,
 * and the renderer has no access to privileged APIs.
 */
import { expect, test } from '@playwright/test';
import { launchApp, setTheme, type LaunchedApp } from './helpers/app';

let app: LaunchedApp;

test.beforeEach(async () => {
  app = await launchApp();
  await app.setViewport(1280, 800);
});

test.afterEach(async () => {
  await app?.close();
});

test('renders the workspace shell with a local Monaco editor', async () => {
  const { page } = app;
  await setTheme(page, 'dark');
  await expect(page.getByTestId('titlebar')).toBeVisible();
  await expect(page.getByTestId('titlebar-context')).toHaveText('SQL Studio');
  await expect(page.getByTestId('titlebar')).toHaveCSS('height', '38px');
  await expect(page.getByTestId('statusbar')).toHaveCSS('height', '22px');
  await expect(page.getByTestId('status-connection')).toHaveText('No connection for this tab');

  const explorer = page.getByTestId('explorer');
  await expect(explorer.getByText('No connections yet')).toBeVisible();
  await expect(explorer.getByText('Add a SQL Server connection to browse databases and run queries.')).toBeVisible();
  await expect(explorer.locator('button', { hasText: 'New connection' })).toBeVisible();

  await expect(page.getByRole('tab', { name: /Query 1/ })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Results' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Messages' })).toBeVisible();

  // Monaco rendered, tokenised as SQL, and its worker started without any network access.
  const editor = page.getByTestId('sql-editor');
  await expect(editor.locator('.monaco-editor')).toBeVisible();
  await editor.locator('.view-lines').click();
  await page.keyboard.type('SELECT TOP (100) name FROM sys.objects');
  await expect(editor.locator('.view-lines')).toContainText('SELECT TOP (100)');
  await expect(editor.locator('.view-lines span.mtk1, .view-lines span[class^="mtk"]').first()).toBeVisible();
  const lang = await page.evaluate(() => document.querySelector('[data-mode-id]')?.getAttribute('data-mode-id'));
  expect(lang).toBe('tsql');
  await page.keyboard.press('End');
  await page.keyboard.type(' -- typed');
  await expect(editor.locator('.view-lines')).toContainText('-- typed');

  expect(app.externalRequests).toEqual([]);
  expect(app.consoleErrors.filter((e) => !/Autofill/.test(e))).toEqual([]);

  await app.screenshot('m1-shell-dark');
});

test('switches between dark and light themes', async () => {
  const { page } = app;
  await setTheme(page, 'dark');
  const darkBg = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  const darkEditorBg = await page
    .getByTestId('sql-editor')
    .locator('.monaco-editor')
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(darkBg).toBe('rgb(20, 22, 25)');
  expect(darkEditorBg).toBe('rgb(20, 22, 25)');

  await setTheme(page, 'light');
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor))
    .toBe('rgb(247, 248, 250)');
  await expect
    .poll(() =>
      page
        .getByTestId('sql-editor')
        .locator('.monaco-editor')
        .evaluate((el) => getComputedStyle(el).backgroundColor),
    )
    .toBe('rgb(247, 248, 250)');
  await app.screenshot('m1-shell-light');

  // Settings dialog drives the same setting.
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toBeVisible();
  await app.screenshot('m1-settings-light');
  await dialog.getByRole('radio', { name: 'Dark' }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  await app.screenshot('m1-settings-dark');
});

test('toggles the explorer and persists layout across relaunch', async () => {
  const { page } = app;
  await setTheme(page, 'dark');
  const explorer = page.getByTestId('explorer');
  await expect(explorer).toBeVisible();
  await page.getByRole('button', { name: 'Toggle explorer' }).click();
  await expect(explorer).toBeHidden();

  // Wait for the debounced workspace.json write, then relaunch with the same userData.
  await page.waitForTimeout(700);
  const userDataDir = app.userDataDir;
  await app.electronApp.close();
  app = await launchApp({ userDataDir });
  await app.setViewport(1280, 800);
  await expect(app.page.getByTestId('explorer')).toBeHidden();
  await expect.poll(() => app.page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  await app.page.getByRole('button', { name: 'Toggle explorer' }).click();
  await expect(app.page.getByTestId('explorer')).toBeVisible();
});

test('renderer cannot reach privileged APIs', async () => {
  const { page } = app;
  const probe = await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    return {
      require: typeof w.require,
      process: typeof w.process,
      module: typeof w.module,
      Buffer: typeof w.Buffer,
      electron: typeof w.electron,
      ipcRenderer: typeof w.ipcRenderer,
      bridgeKeys: Object.keys(window.sqlStudio).sort(),
      bridgeFrozen: Object.isFrozen(window.sqlStudio),
      bridgeIpcRenderer: typeof (window.sqlStudio as unknown as Record<string, unknown>).ipcRenderer,
    };
  });
  expect(probe).toEqual({
    require: 'undefined',
    process: 'undefined',
    module: 'undefined',
    Buffer: 'undefined',
    electron: 'undefined',
    ipcRenderer: 'undefined',
    bridgeKeys: ['invoke', 'on', 'platform'],
    bridgeFrozen: true,
    bridgeIpcRenderer: 'undefined',
  });

  // Channels outside the frozen allowlist are rejected by the preload.
  const rejected = await page.evaluate(() =>
    (window.sqlStudio.invoke as (c: string, i?: unknown) => Promise<unknown>)('fs:readFile', '/etc/passwd'),
  );
  expect(rejected).toMatchObject({ ok: false, error: { code: 'channel_not_allowed' } });
  const onRejected = await page.evaluate(() => {
    try {
      (window.sqlStudio.on as (c: string, cb: () => void) => void)('evil:event', () => undefined);
      return 'subscribed';
    } catch {
      return 'threw';
    }
  });
  expect(onRejected).toBe('threw');

  // Allowed channels still validate input in main.
  const invalid = await page.evaluate(() => window.sqlStudio.invoke('settings:update', { editorFontSize: 'huge' }));
  expect(invalid).toMatchObject({ ok: false, error: { code: 'invalid_input' } });

  // Handlers answer with a typed error rather than crashing.
  const missing = await page.evaluate(() => window.sqlStudio.invoke('connections:connect', { id: 'x' }));
  expect(missing).toMatchObject({ ok: false, error: { code: 'not_found', kind: 'validation' } });

  // Navigation and popups are blocked.
  await page.evaluate(() => window.open('http://example.com'));
  expect(app.electronApp.windows()).toHaveLength(1);
  const urlBefore = page.url();
  await page.evaluate(() => {
    window.location.href = 'https://example.com';
  });
  await page.waitForTimeout(300);
  expect(page.url()).toBe(urlBefore);

  // Production CSP is present.
  const csp = await page.evaluate(
    () => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '',
  );
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("script-src 'self'");
  expect(csp).not.toMatch(/https?:/);
});

test('F6 pressed twice in quick succession from the editor moves focus two panes', async () => {
  const { page } = app;
  const pane = () =>
    page.evaluate(() => document.activeElement?.closest<HTMLElement>('[data-pane]')?.dataset.pane ?? null);
  const order = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-pane]')]
      .filter((el) => el.getClientRects().length > 0)
      .map((el) => el.dataset.pane),
  );
  await page.getByTestId('sql-editor').locator('.view-lines').click();
  await expect.poll(pane).toBe('editor');
  await page.keyboard.press('F6'); // Monaco keybinding (source 'editor')
  await page.waitForTimeout(40); // key-repeat / fast double press
  await page.keyboard.press('F6'); // page pane keys (source 'keyboard')
  const from = order.indexOf('editor');
  await expect.poll(pane).toBe(order[(from + 2) % order.length]);
});

test('menu shortcuts never act on the tabs behind a modal dialog', async () => {
  const { page } = app;
  const menu = (top: string, label: string) =>
    app.electronApp.evaluate(
      ({ Menu }, [t, l]) => {
        const sub = Menu.getApplicationMenu()?.items.find((i) => i.label === t)?.submenu;
        sub?.items.find((i) => i.label === l)?.click();
      },
      [top, label] as const,
    );
  const tabs = page.getByTestId('query-tab');
  await expect(tabs).toHaveCount(1);
  await menu('Help', 'Keyboard Shortcuts');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  await menu('File', 'New Query');
  await page.waitForTimeout(200);
  await expect(tabs).toHaveCount(1);
  await menu('File', 'Close Tab');
  await page.waitForTimeout(200);
  await expect(tabs).toHaveCount(1);
  await expect(dialog).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await menu('File', 'New Query');
  await expect(tabs).toHaveCount(2);
});

test('View > Show Query History (Cmd+Y) opens the history even while the explorer is hidden', async () => {
  const { page } = app;
  const menu = (top: string, label: string) =>
    app.electronApp.evaluate(
      ({ Menu }, [t, l]) => {
        const sub = Menu.getApplicationMenu()?.items.find((i) => i.label === t)?.submenu;
        sub?.items.find((i) => i.label === l)?.click();
      },
      [top, label] as const,
    );
  const sidebar = page.locator('[data-pane="explorer"]');
  await expect(sidebar).toBeVisible();
  await menu('View', 'Toggle Explorer');
  await expect(sidebar).toBeHidden();
  await menu('View', 'Show Query History');
  await expect(sidebar).toBeVisible();
  await expect(sidebar.getByRole('radio', { name: 'History' })).toHaveAttribute('aria-checked', 'true');
});
