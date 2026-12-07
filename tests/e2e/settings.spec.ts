/**
 * M6 settings dialog and shell follow-ups through the real built app: Cmd+, (native menu item),
 * appearance / SQL / privacy controls applying live and persisting, restore-unsaved-text across a
 * relaunch, View > Zoom, and the quit/close confirmation handshake (guard enabled per launch).
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { config } from 'dotenv';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, ROOT, setTheme, type LaunchedApp } from './helpers/app';

config({ path: join(ROOT, '.env.test.local'), quiet: true });
const db = {
  server: process.env.SQLSTUDIO_TEST_SERVER ?? 'localhost',
  port: Number(process.env.SQLSTUDIO_TEST_PORT ?? '1433'),
  user: process.env.SQLSTUDIO_TEST_USER ?? '',
  password: process.env.SQLSTUDIO_TEST_PASSWORD ?? '',
  database: process.env.SQLSTUDIO_TEST_DATABASE ?? '',
  trustCert: process.env.SQLSTUDIO_TEST_TRUST_CERT === '1',
};
const dbConfigured = Boolean(db.database && db.user && db.password);

const TMP_ROOT = join(ROOT, 'artifacts/verification/tmp');
let app: LaunchedApp | undefined;
let userDataDir: string;

test.beforeEach(async () => {
  await mkdir(TMP_ROOT, { recursive: true });
  userDataDir = await mkdtemp(join(TMP_ROOT, 'e2e-settings-'));
});

test.afterEach(async () => {
  await app?.close().catch(() => undefined);
  app = undefined;
  await rm(userDataDir, { recursive: true, force: true });
});

async function start(env?: Record<string, string>, viewport = true): Promise<LaunchedApp> {
  app = await launchApp({ userDataDir, env });
  if (viewport) await app.setViewport(1280, 800);
  await expect(app.page.getByTestId('query-tab')).toHaveCount(1);
  return app;
}

async function relaunch(viewport = true): Promise<LaunchedApp> {
  await app?.electronApp.close();
  return start(undefined, viewport);
}

/** Clicks a native menu item anywhere in the application menu (same path as its accelerator). */
async function clickMenuItem(target: LaunchedApp, label: string): Promise<void> {
  await target.electronApp.evaluate(({ Menu }, wanted) => {
    type Item = Electron.MenuItem;
    const find = (items: Item[]): Item | undefined => {
      for (const item of items) {
        if (item.label === wanted) return item;
        const nested = item.submenu ? find(item.submenu.items) : undefined;
        if (nested) return nested;
      }
      return undefined;
    };
    const item = find(Menu.getApplicationMenu()?.items ?? []);
    if (!item) throw new Error(`No menu item ${wanted}`);
    item.click();
  }, label);
}

async function openSettings(target: LaunchedApp, section: 'appearance' | 'sql' | 'privacy' | 'about' = 'appearance') {
  const dialog = target.page.getByTestId('settings-dialog');
  if (!(await dialog.isVisible())) {
    await clickMenuItem(target, 'Settings…');
    await expect(dialog).toBeVisible();
  }
  await target.page.getByTestId(`settings-nav-${section}`).click();
  return dialog;
}

const settings = (page: Page) =>
  page.evaluate(async () => {
    const res = await window.sqlStudio.invoke('settings:get', undefined);
    if (!res.ok) throw new Error(res.error.message);
    return res.value as Record<string, unknown> & { formatting: Record<string, unknown> };
  });

const editorLines = (page: Page) => page.getByTestId('sql-editor').locator('.view-lines');
const tab = (page: Page, title: string) =>
  page.getByTestId('query-tab').filter({ has: page.getByTestId('query-tab-title').getByText(title, { exact: true }) });

async function editorText(page: Page): Promise<string> {
  const text = await editorLines(page).evaluate((el) =>
    [...el.querySelectorAll('.view-line')]
      .map((line) => ({ top: parseFloat((line as HTMLElement).style.top), text: line.textContent ?? '' }))
      .sort((a, b) => a.top - b.top)
      .map((l) => l.text)
      .join('\n'),
  );
  return text.replace(/\u00a0/g, ' ');
}

async function typeInEditor(page: Page, text: string): Promise<void> {
  await editorLines(page).click();
  await page.keyboard.press('Meta+A');
  await page.keyboard.insertText(text);
}

async function pickOption(page: Page, trigger: Locator, option: string): Promise<void> {
  await trigger.click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

async function commitNumber(page: Page, input: Locator, value: string): Promise<void> {
  await input.fill(value);
  await input.press('Enter');
  await page.waitForTimeout(100);
}

test('opens from the menu, applies theme, editor font, zoom and density live, and persists them', async () => {
  const current = await start();
  const { page } = current;
  const dialog = await openSettings(current);

  // Theme: dark -> light -> system.
  await dialog.getByRole('radio', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await dialog.getByRole('radio', { name: 'Light' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await dialog.getByRole('radio', { name: 'System' }).click();
  await expect.poll(async () => (await settings(page)).theme).toBe('system');
  await dialog.getByRole('radio', { name: 'Dark' }).click();

  // Editor font size: the stepper updates Monaco.
  const fontSize = () => editorLines(page).evaluate((el) => getComputedStyle(el).fontSize);
  expect(await fontSize()).toBe('13px');
  const inc = dialog.getByRole('button', { name: 'Increase editor font size' });
  await inc.click();
  await inc.click();
  await expect(dialog.getByTestId('stepper-value')).toHaveText('15');
  await expect.poll(fontSize).toBe('15px');
  await dialog.getByRole('button', { name: 'Decrease editor font size' }).click();
  await expect.poll(fontSize).toBe('14px');

  // Editor font family: preset, then custom text.
  await pickOption(page, dialog.getByRole('combobox', { name: 'Editor font' }), 'Menlo');
  await expect.poll(async () => (await settings(page)).editorFontFamily).toContain('Menlo');
  await pickOption(page, dialog.getByRole('combobox', { name: 'Editor font' }), 'Custom…');
  const custom = dialog.getByRole('textbox', { name: 'Custom editor font family' });
  await custom.fill('"Fira Code", monospace');
  await custom.press('Enter');
  await expect.poll(async () => (await settings(page)).editorFontFamily).toBe('"Fira Code", monospace');

  // Grid density.
  await dialog.getByRole('radio', { name: 'Comfortable' }).click();
  await expect.poll(async () => (await settings(page)).gridDensity).toBe('comfortable');

  // Zoom: select drives webContents; View > Zoom In steps the same setting.
  const zoomFactor = () =>
    current.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getZoomFactor());
  await pickOption(page, dialog.getByRole('combobox', { name: 'Application zoom' }), '110%');
  await expect.poll(zoomFactor).toBeCloseTo(1.1, 2);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await clickMenuItem(current, 'Zoom In');
  await expect.poll(zoomFactor).toBeCloseTo(1.25, 2);
  await clickMenuItem(current, 'Actual Size');
  await expect.poll(zoomFactor).toBeCloseTo(1, 2);
  await clickMenuItem(current, 'Zoom Out');
  await expect.poll(zoomFactor).toBeCloseTo(0.9, 2);

  // Everything survives a relaunch.
  // A zoomed window cannot be resized to an exact CSS viewport, so skip it here.
  const next = await relaunch(false);
  expect(await settings(next.page)).toMatchObject({
    theme: 'dark',
    editorFontSize: 14,
    editorFontFamily: '"Fira Code", monospace',
    gridDensity: 'comfortable',
    appZoom: 0.9,
  });
  await expect.poll(() => zoomFactorOf(next)).toBeCloseTo(0.9, 2);
});

async function zoomFactorOf(target: LaunchedApp): Promise<number> {
  return target.electronApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.webContents.getZoomFactor(),
  );
}

test('no menu accelerator uses Option, so Option-key characters stay typeable', async () => {
  const current = await start();
  const accelerators = await current.electronApp.evaluate(({ Menu }) => {
    const out: string[] = [];
    const walk = (items: Electron.MenuItem[]) =>
      items.forEach((i) => {
        if (i.accelerator && /alt|option/i.test(String(i.accelerator)))
          out.push(`${i.label}: ${String(i.accelerator)}`);
        if (i.submenu) walk(i.submenu.items);
      });
    walk(Menu.getApplicationMenu()?.items ?? []);
    return out;
  });
  // Cmd+Option chords (Replace) cannot type a character; bare Alt+letter and Cmd+Alt+=/-/0 are gone. (Hide Others is a system role.)
  expect(accelerators.filter((a) => !/^(Replace|Hide Others): /.test(a))).toEqual([]);
});

test('SQL section clamps values, applies formatting options and feeds defaults into new connections', async () => {
  const current = await start();
  const { page } = current;
  const dialog = await openSettings(current, 'sql');

  const preview = dialog.getByRole('textbox', { name: 'Maximum preview rows' });
  await commitNumber(page, preview, '5000000');
  await expect(preview).toHaveValue('1,000,000');
  await expect.poll(async () => (await settings(page)).previewRowLimit).toBe(1_000_000);
  await commitNumber(page, preview, '5');
  await expect(preview).toHaveValue('100');
  await expect.poll(async () => (await settings(page)).previewRowLimit).toBe(100);
  await commitNumber(page, preview, '25000');
  await expect.poll(async () => (await settings(page)).previewRowLimit).toBe(25_000);

  await commitNumber(page, dialog.getByRole('textbox', { name: 'Default Select Top row count' }), '200');
  await commitNumber(page, dialog.getByRole('textbox', { name: 'Default connection timeout' }), '30');
  await commitNumber(page, dialog.getByRole('textbox', { name: 'Default query timeout' }), '120');
  await dialog.getByRole('radio', { name: 'lower' }).click();
  await dialog.getByRole('radio', { name: '2 spaces' }).click();
  await dialog.getByRole('switch', { name: 'Indent with tabs' }).click();
  await dialog.getByRole('switch', { name: 'Ask before running on production connections' }).click();
  await expect
    .poll(async () => settings(page))
    .toMatchObject({
      selectTopCount: 200,
      connectTimeoutMs: 30_000,
      queryTimeoutMs: 120_000,
      confirmProductionExecution: false,
      formatting: { keywordCase: 'lower', indent: 2, tabs: true },
    });

  // New connection profiles start from these defaults.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await clickMenuItem(current, 'New Connection…');
  await page.getByRole('button', { name: 'Advanced' }).click();
  const connect = page.getByRole('textbox', { name: 'Connect timeout' });
  await expect(connect).toHaveValue('30');
  await expect(page.getByRole('textbox', { name: 'Query timeout' })).toHaveValue('120');
});

test('privacy: history is opt-in, clear and forget-all need confirmation', async () => {
  const current = await start();
  const { page } = current;
  const saved = await page.evaluate(async () => {
    const res = await window.sqlStudio.invoke('connections:save', {
      profile: {
        name: 'Keeper',
        environment: 'development',
        server: 'localhost',
        port: 1433,
        authType: 'sql',
        username: 'sa',
        rememberPassword: true,
      },
      password: 'not-a-real-password',
    } as never);
    return res.ok ? 'ok' : res.error.message;
  });
  expect(saved).toBe('ok');
  await page.reload();
  await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]');

  const dialog = await openSettings(current, 'privacy');
  expect((await settings(page)).historyEnabled).toBe(false);
  expect((await settings(page)).restoreUnsavedText).toBe(false);
  await expect(dialog.getByText('SQL text can contain confidential data')).toBeVisible();
  await dialog.getByRole('switch', { name: 'Keep query history' }).click();
  await expect.poll(async () => (await settings(page)).historyEnabled).toBe(true);
  await pickOption(page, dialog.getByRole('combobox', { name: 'History retention' }), '500 entries');
  await expect.poll(async () => (await settings(page)).historyLimit).toBe(500);

  // Clear history: confirm dialog, cancel keeps the dialog's state, confirm runs.
  await dialog.getByRole('button', { name: 'Clear history…' }).click();
  const confirmHistory = page.getByTestId('confirm-clear-history');
  await expect(confirmHistory).toBeVisible();
  await confirmHistory.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirmHistory).toBeHidden();
  await dialog.getByRole('button', { name: 'Clear history…' }).click();
  await confirmHistory.getByRole('button', { name: 'Clear history' }).click();
  await expect(dialog.getByTestId('privacy-done')).toHaveText('Query history cleared.');

  // Forget all passwords.
  const forget = dialog.getByRole('button', { name: 'Forget passwords…' });
  await expect(forget).toBeEnabled();
  await forget.click();
  await page.getByTestId('confirm-forget-passwords').getByRole('button', { name: 'Forget passwords' }).click();
  await expect(forget).toBeDisabled();
  const profiles = await page.evaluate(async () => {
    const res = await window.sqlStudio.invoke('connections:list', undefined);
    return res.ok ? (res.value as Array<{ hasSavedPassword: boolean; rememberPassword: boolean }>) : [];
  });
  expect(profiles.length).toBeGreaterThan(0);
  expect(profiles.every((p) => !p.hasSavedPassword && !p.rememberPassword)).toBe(true);

  // About.
  await dialog.getByTestId('settings-nav-about').click();
  await expect(dialog.getByTestId('about-privacy')).toContainText('No telemetry');
  await expect(dialog.getByText('Chromium')).toBeVisible();
});

test('restore unsaved text: off drops it on relaunch, on brings it back', async () => {
  let current = await start();
  let dialog = await openSettings(current, 'privacy');
  await expect(dialog.getByRole('switch', { name: 'Restore unsaved query text on restart' })).toHaveAttribute(
    'aria-checked',
    'false',
  );
  await page_escape(current);
  await typeInEditor(current.page, 'SELECT 1 AS not_restored;');
  await current.page.waitForTimeout(900);
  expect(await readFile(join(userDataDir, 'workspace.json'), 'utf8')).not.toContain('not_restored');
  current = await relaunch();
  expect((await editorText(current.page)).trim()).toBe('');

  dialog = await openSettings(current, 'privacy');
  await dialog.getByRole('switch', { name: 'Restore unsaved query text on restart' }).click();
  await expect.poll(async () => (await settings(current.page)).restoreUnsavedText).toBe(true);
  await page_escape(current);
  await typeInEditor(current.page, 'SELECT 2 AS restored_text;');
  await current.page.waitForTimeout(900);
  current = await relaunch();
  await expect.poll(() => editorText(current.page)).toBe('SELECT 2 AS restored_text;');
  await expect(tab(current.page, 'Query 1')).toHaveAttribute('data-dirty', 'true');

  // Turning it off again removes the text from disk.
  dialog = await openSettings(current, 'privacy');
  await dialog.getByRole('switch', { name: 'Restore unsaved query text on restart' }).click();
  await expect.poll(async () => readFile(join(userDataDir, 'workspace.json'), 'utf8')).not.toContain('restored_text');
});

async function page_escape(target: LaunchedApp): Promise<void> {
  await target.page.keyboard.press('Escape');
  await expect(target.page.getByTestId('settings-dialog')).toBeHidden();
}

test.describe('quit confirmation', () => {
  const guarded = { SQLSTUDIO_E2E_QUIT_GUARD: '1' };

  test('quits immediately when nothing is at risk', async () => {
    const current = await start(guarded);
    const closed = current.electronApp.waitForEvent('close');
    await current.electronApp.evaluate(({ app: electronApp }) => electronApp.quit());
    await closed;
  });

  test('asks before quitting or closing with a dirty tab; Cancel keeps the app, Discard quits', async () => {
    const current = await start(guarded);
    const { page } = current;
    await typeInEditor(page, 'SELECT 1 AS precious;');
    await expect(tab(page, 'Query 1')).toHaveAttribute('data-dirty', 'true');

    const dialog = page.getByTestId('quit-dialog');
    await current.electronApp.evaluate(({ app: electronApp }) => electronApp.quit());
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('quit-dirty')).toContainText('Query 1');
    await expect(dialog.getByTestId('quit-transactions')).toHaveCount(0);
    await current.setViewport(1280, 800);
    await setTheme(page, 'dark');
    await current.screenshot('m6-quit-confirm');
    await dialog.getByTestId('quit-cancel').click();
    await expect(dialog).toBeHidden();
    expect(await editorText(page)).toBe('SELECT 1 AS precious;');

    // Closing the window (red traffic light) asks too.
    await current.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(await current.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);

    const closed = current.electronApp.waitForEvent('close');
    await current.electronApp.evaluate(({ app: electronApp }) => electronApp.quit());
    await dialog.getByTestId('quit-confirm').click();
    await closed;
  });

  test('does not ask about dirty text that is saved for restore, and quitting right away still saves it', async () => {
    const current = await start(guarded);
    await current.page.evaluate(() => window.sqlStudio.invoke('settings:update', { restoreUnsavedText: true }));
    await typeInEditor(current.page, 'SELECT 1 AS kept;');
    await expect(tab(current.page, 'Query 1')).toHaveAttribute('data-dirty', 'true');
    // Quit inside the debounce window of the workspace write.
    const closed = current.electronApp.waitForEvent('close');
    await current.electronApp.evaluate(({ app: electronApp }) => electronApp.quit());
    await closed;
    app = undefined;

    const next = await start();
    await expect.poll(() => editorText(next.page)).toBe('SELECT 1 AS kept;');
    await expect(tab(next.page, 'Query 1')).toHaveAttribute('data-dirty', 'true');
  });

  test('quitting right after a layout change still saves the layout', async () => {
    const current = await start(guarded);
    await current.page.getByRole('button', { name: 'Toggle explorer' }).click();
    await expect(current.page.getByTestId('explorer')).toBeHidden();
    // Quit inside the debounce window of the layout write.
    const closed = current.electronApp.waitForEvent('close');
    await current.electronApp.evaluate(({ app: electronApp }) => electronApp.quit());
    await closed;
    app = undefined;

    const next = await start();
    await expect(next.page.getByRole('button', { name: 'Toggle explorer' })).toBeVisible();
    await expect(next.page.getByTestId('explorer')).toBeHidden();
  });

  test('falls back to a native dialog when the renderer never answers', async () => {
    const current = await start(guarded);
    await current.electronApp.evaluate(({ dialog }) => {
      (globalThis as { __asked?: number }).__asked = 0;
      dialog.showMessageBox = (async () => {
        (globalThis as { __asked?: number }).__asked = ((globalThis as { __asked?: number }).__asked ?? 0) + 1;
        return { response: 0, checkboxChecked: false };
      }) as never;
    });
    // Block the renderer's main thread so it cannot answer within main's 3 s window.
    void current.page.evaluate(() => {
      const end = Date.now() + 5000;
      while (Date.now() < end);
    });
    await current.electronApp.evaluate(({ app: electronApp }) => electronApp.quit());
    await expect
      .poll(() => current.electronApp.evaluate(() => (globalThis as { __asked?: number }).__asked), { timeout: 8000 })
      .toBe(1);
    // Cancelled in the native dialog: still running.
    expect(await current.page.title()).toBeDefined();
  });

  test.describe('with an open transaction', () => {
    test.skip(!dbConfigured, 'No test SQL Server configured (.env.test.local missing or incomplete)');

    test('warns that quitting rolls back uncommitted work', async () => {
      const current = await start(guarded);
      const { page } = current;
      await page.evaluate(() => window.sqlStudio.invoke('settings:update', { restoreUnsavedText: true }));
      const id = await page.evaluate(async (d) => {
        const res = await window.sqlStudio.invoke('connections:save', {
          profile: {
            name: 'Txn server',
            environment: 'development',
            server: d.server,
            port: d.port,
            authType: 'sql',
            username: d.user,
            trustServerCertificate: d.trustCert,
            defaultDatabase: d.database,
            rememberPassword: true,
          },
          password: d.password,
        } as never);
        if (!res.ok) throw new Error(res.error.message);
        return (res.value as { id: string }).id;
      }, db);
      await page.reload();
      await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]');
      await page.evaluate((i) => window.sqlStudio.invoke('connections:connect', { id: i }), id);
      await page.getByTestId('connection-chip').click();
      await page
        .getByTestId('connection-menu')
        .getByRole('menuitem', { name: /Txn server/ })
        .click();
      await typeInEditor(page, 'BEGIN TRAN;');
      await page.keyboard.press('Meta+Enter');
      await expect(page.getByTestId('status-duration')).toBeVisible();
      await expect(page.getByTestId('status-execution')).toHaveCount(0);

      const dialog = page.getByTestId('quit-dialog');
      await current.electronApp.evaluate(({ app: electronApp }) => electronApp.quit());
      await expect(dialog.getByTestId('quit-transactions')).toContainText('SQL Server rolls back uncommitted work');
      await expect(dialog.getByTestId('quit-dirty')).toHaveCount(0);
      await dialog.getByTestId('quit-cancel').click();
      await expect(dialog).toBeHidden();

      const closed = current.electronApp.waitForEvent('close');
      await current.electronApp.evaluate(({ app: electronApp }) => electronApp.quit());
      await dialog.getByTestId('quit-confirm').click();
      await closed;
    });
  });
});

test('screenshots: settings sections in dark and light', async () => {
  const current = await start();
  const { page } = current;
  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    for (const section of ['appearance', 'sql', 'privacy'] as const) {
      await openSettings(current, section);
      await current.screenshot(`m6-settings-${section}-${theme}`);
    }
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('settings-dialog')).toBeHidden();
  }
});

test('a number field committed by clicking another control keeps both changes', async () => {
  const current = await start();
  const { page } = current;
  const dialog = await openSettings(current, 'sql');
  // Typing a value and then clicking a switch commits the field on blur and the switch on click.
  await dialog.getByRole('textbox', { name: 'Default Select Top row count' }).fill('250');
  await dialog.getByRole('switch', { name: 'Indent with tabs' }).click();
  await page.waitForTimeout(300);
  expect(await settings(page)).toMatchObject({ selectTopCount: 250, formatting: { tabs: true } });
  const next = await relaunch();
  expect(await settings(next.page)).toMatchObject({ selectTopCount: 250, formatting: { tabs: true } });
});
