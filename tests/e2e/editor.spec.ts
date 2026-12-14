/**
 * M4 query editor through the real built app: tabs (independent text/context, rename, reorder,
 * duplicate, close prompts), T-SQL highlighting, formatting, comment toggle, .sql open/save via
 * stubbed native dialogs + the main-process path allowlist, tab restore, and — against the real
 * test SQL Server — Cmd+Enter execution, per-tab context and the production confirmation.
 */
import { expect, test, type Page } from '@playwright/test';
import { config } from 'dotenv';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
const SIZES = [
  [1280, 800],
  [1440, 900],
  [1920, 1080],
] as const;

let app: LaunchedApp | undefined;
let userDataDir: string;
let filesDir: string;

test.beforeEach(async () => {
  await mkdir(TMP_ROOT, { recursive: true });
  userDataDir = await mkdtemp(join(TMP_ROOT, 'e2e-editor-'));
  filesDir = await mkdtemp(join(TMP_ROOT, 'e2e-editor-files-'));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(userDataDir, { recursive: true, force: true });
  await rm(filesDir, { recursive: true, force: true });
});

async function start(): Promise<LaunchedApp> {
  app = await launchApp({ userDataDir });
  await app.setViewport(1280, 800);
  await setTheme(app.page, 'dark');
  await expect(app.page.getByTestId('query-tab')).toHaveCount(1);
  return app;
}

async function relaunch(): Promise<LaunchedApp> {
  await app?.electronApp.close();
  app = await launchApp({ userDataDir });
  await app.setViewport(1280, 800);
  return app;
}

/** Clicks a real native menu item (the same path as a menu accelerator). */
async function clickMenu(target: LaunchedApp, top: string, label: string): Promise<void> {
  await target.electronApp.evaluate(
    ({ Menu }, [topLabel, itemLabel]) => {
      const menu = Menu.getApplicationMenu()?.items.find((i) => i.label === topLabel)?.submenu;
      const item = menu?.items.find((i) => i.label === itemLabel);
      if (!item) throw new Error(`No menu item ${topLabel} > ${itemLabel}`);
      item.click();
    },
    [top, label] as const,
  );
}

async function stubOpenDialog(target: LaunchedApp, path: string | null): Promise<void> {
  await target.electronApp.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = (async () => ({ canceled: p === null, filePaths: p ? [p] : [] })) as never;
  }, path);
}

async function stubSaveDialog(target: LaunchedApp, path: string | null): Promise<void> {
  await target.electronApp.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = (async () => ({ canceled: p === null, filePath: p ?? '' })) as never;
  }, path);
}

const tabs = (page: Page) => page.getByTestId('query-tab');
const tab = (page: Page, title: string | RegExp) =>
  tabs(page).filter({ has: page.getByTestId('query-tab-title').getByText(title, { exact: true }) });
const editorLines = (page: Page) => page.getByTestId('sql-editor').locator('.view-lines');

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

/** Replaces the editor text (insertText avoids auto-closing/auto-indent while typing). */
async function setEditorText(page: Page, text: string): Promise<void> {
  await editorLines(page).click();
  await page.keyboard.press('Meta+A');
  await page.keyboard.insertText(text);
}

async function tabTitles(page: Page): Promise<string[]> {
  return tabs(page).getByTestId('query-tab-title').allTextContents();
}

test('tabs keep independent text, can be renamed, reordered, duplicated and closed with prompts', async () => {
  const { page } = await start();
  await setEditorText(page, 'SELECT 1 AS first_tab');
  await expect(tab(page, 'Query 1')).toHaveAttribute('data-dirty', 'true');

  await page.getByRole('button', { name: 'New query' }).click();
  await expect(tabs(page)).toHaveCount(2);
  await expect(tab(page, 'Query 2')).toHaveAttribute('aria-selected', 'true');
  expect((await editorText(page)).trim()).toBe('');
  await page.keyboard.insertText('SELECT 2 AS second_tab');

  await tab(page, 'Query 1').click();
  await expect.poll(() => editorText(page)).toBe('SELECT 1 AS first_tab');
  await tab(page, 'Query 2').click();
  await expect.poll(() => editorText(page)).toBe('SELECT 2 AS second_tab');

  // Rename by double-click.
  await tab(page, 'Query 2').getByTestId('query-tab-title').dblclick();
  const input = page.getByRole('textbox', { name: 'Tab name' });
  await expect(input).toBeFocused();
  await input.fill('Orders report');
  await input.press('Enter');
  expect(await tabTitles(page)).toEqual(['Query 1', 'Orders report']);

  // Drag "Orders report" before "Query 1".
  const source = await tab(page, 'Orders report').boundingBox();
  const target = await tab(page, 'Query 1').boundingBox();
  await page.mouse.move(source!.x + 20, source!.y + source!.height / 2);
  await page.mouse.down();
  await page.mouse.move(source!.x - 10, source!.y + source!.height / 2, { steps: 4 });
  await page.mouse.move(target!.x + 5, target!.y + target!.height / 2, { steps: 6 });
  await expect(page.getByTestId('tab-drop-indicator')).toBeVisible();
  await page.mouse.up();
  expect(await tabTitles(page)).toEqual(['Orders report', 'Query 1']);

  // Duplicate from the context menu copies the text into a new, active tab.
  await tab(page, 'Query 1').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  expect(await tabTitles(page)).toEqual(['Orders report', 'Query 1', 'Query 1 copy']);
  await expect.poll(() => editorText(page)).toBe('SELECT 1 AS first_tab');
  await expect(tab(page, 'Query 1 copy')).toHaveAttribute('data-dirty', 'true');

  // Close with unsaved changes: Cancel keeps it, Don't save closes it.
  await page.mouse.move(0, 0);
  await app!.screenshot('m4-editor-tabs');
  await tab(page, 'Query 1').getByRole('button', { name: 'Close Query 1' }).click({ force: true });
  const prompt = page.getByTestId('unsaved-prompt');
  await expect(prompt).toBeVisible();
  await expect(prompt).toContainText('Save changes to “Query 1”?');
  await app!.screenshot('m4-editor-unsaved-prompt');
  await prompt.getByRole('button', { name: 'Cancel' }).click();
  expect(await tabTitles(page)).toEqual(['Orders report', 'Query 1', 'Query 1 copy']);
  await tab(page, 'Query 1').getByRole('button', { name: 'Close Query 1' }).click({ force: true });
  await page.getByTestId('unsaved-prompt').getByRole('button', { name: 'Don’t save' }).click();
  expect(await tabTitles(page)).toEqual(['Orders report', 'Query 1 copy']);

  // Close tab from the native menu (Cmd+W) closes only the active tab.
  await tab(page, 'Orders report').click();
  await clickMenu(app!, 'File', 'Close Tab');
  await page.getByTestId('unsaved-prompt').getByRole('button', { name: 'Don’t save' }).click();
  expect(await tabTitles(page)).toEqual(['Query 1 copy']);

  // Middle click closes too; an empty untitled tab closes without asking.
  await page.getByRole('button', { name: 'New query' }).click();
  await tabs(page).nth(1).click({ button: 'middle' });
  expect(await tabTitles(page)).toEqual(['Query 1 copy']);

  // Overflow: the strip scrolls (active tab kept in view) and lists every tab in a menu.
  for (let i = 0; i < 12; i++) await page.getByRole('button', { name: 'New query' }).click();
  await expect(tab(page, 'Query 12')).toBeInViewport();
  await expect(page.getByTestId('status-cursor')).toHaveText('Ln 1, Col 1');
  const allTabs = page.getByRole('button', { name: 'All tabs' });
  await expect(allTabs).toBeVisible();
  await page.mouse.move(0, 0);
  await app!.screenshot('m4-editor-tabs-overflow');
  await allTabs.click();
  await page.getByRole('menuitem', { name: 'Query 1 copy' }).click();
  await expect(tab(page, 'Query 1 copy')).toHaveAttribute('aria-selected', 'true');
  await expect(tab(page, 'Query 1 copy')).toBeInViewport();
  expect(app!.consoleErrors.filter((e) => !/Autofill/.test(e))).toEqual([]);
});

test('rapid Close Tab presses (Cmd+W key repeat) close one tab each and still stop at unsaved changes', async () => {
  const { page } = await start();
  const pressCloseTab = (times: number) =>
    app!.electronApp.evaluate(({ Menu }, n) => {
      const file = Menu.getApplicationMenu()?.items.find((i) => i.label === 'File')?.submenu;
      const item = file?.items.find((i) => i.label === 'Close Tab');
      for (let i = 0; i < n; i++) item?.click();
    }, times);

  for (let i = 0; i < 9; i++) await page.getByRole('button', { name: 'New query' }).click();
  await expect(tabs(page)).toHaveCount(10);
  await pressCloseTab(9);
  await expect(tabs(page)).toHaveCount(1);
  await page.waitForTimeout(300);
  expect(await tabTitles(page)).toEqual(['Query 1']);

  // Query 1 (dirty), Query 2, Query 3 (active): three presses close 3, 2, then ask about 1.
  await setEditorText(page, 'SELECT 1 AS keep_me');
  await page.getByRole('button', { name: 'New query' }).click();
  await page.getByRole('button', { name: 'New query' }).click();
  await expect(tabs(page)).toHaveCount(3);
  await pressCloseTab(3);
  const prompt = page.getByTestId('unsaved-prompt');
  await expect(prompt).toContainText('Save changes to “Query 1”?');
  expect(await tabTitles(page)).toEqual(['Query 1']);
  // A press while the prompt is up is not another close request.
  await pressCloseTab(1);
  await prompt.getByRole('button', { name: 'Cancel' }).click();
  await expect(prompt).toBeHidden();
  await page.waitForTimeout(300);
  await expect(prompt).toBeHidden();
  expect(await tabTitles(page)).toEqual(['Query 1']);
  expect(app!.consoleErrors.filter((e) => !/Autofill/.test(e))).toEqual([]);
});

test('highlights T-SQL, formats, toggles comments and screenshots both themes', async () => {
  const { page } = await start();
  const sql = [
    '-- Orders shipped this week',
    'DECLARE @since datetime2 = DATEADD(day, -7, SYSDATETIME());',
    "SELECT TOP (100) o.[Order Id], c.Name, N'shipped' AS status, 42.5 AS ratio",
    'FROM dbo.Orders AS o',
    'JOIN dbo.Customers c ON c.Id = o.CustomerId /* outer /* nested */ still comment */',
    'WHERE o.ShippedAt >= @since AND o.Total > 0',
    'ORDER BY o.ShippedAt DESC;',
    'GO',
    'SELECT COUNT(*) FROM #recent;',
  ].join('\n');
  await setEditorText(page, sql);
  await page.keyboard.press('Meta+ArrowUp');

  const colorOf = (text: string) =>
    editorLines(page)
      .locator('span > span')
      .filter({ hasText: new RegExp(`^${text.replace(/[[\]()*@#.]/g, '\\$&').replace(/ /g, '\\s')}$`) })
      .first()
      .evaluate((el) => {
        const style = getComputedStyle(el);
        return { color: style.color, weight: style.fontWeight, italic: style.fontStyle };
      });
  const keyword = await colorOf('SELECT');
  expect(keyword.color).toBe('rgb(121, 171, 235)');
  expect((await colorOf('GO')).weight).toBe('700');
  expect((await colorOf("N'shipped'")).color).toBe('rgb(159, 203, 133)');
  expect((await colorOf('42.5')).color).toBe('rgb(227, 169, 107)');
  expect((await colorOf('-- Orders shipped this week')).italic).toBe('italic');
  expect((await colorOf('DATEADD')).color).toBe('rgb(195, 166, 240)');
  await expect(page.getByTestId('status-cursor')).toHaveText('Ln 1, Col 1');

  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    await page.waitForTimeout(250); // let ≤120 ms colour transitions settle
    for (const [w, h] of SIZES) {
      await app!.setViewport(w, h);
      await app!.screenshot(`m4-editor-highlighting-${theme}-${w}x${h}`);
    }
  }
  await app!.setViewport(1280, 800);
  await setTheme(page, 'dark');

  // Cmd+/ toggles a -- comment on the current line (Monaco keybinding, '--' from our language).
  await editorLines(page).click();
  await page.keyboard.press('Meta+ArrowDown');
  await page.keyboard.press('Meta+/');
  await expect.poll(async () => (await editorText(page)).split('\n').at(-1)).toBe('-- SELECT COUNT(*) FROM #recent;');
  await page.keyboard.press('Meta+/');
  await expect.poll(async () => (await editorText(page)).split('\n').at(-1)).toBe('SELECT COUNT(*) FROM #recent;');

  // Cmd+Shift+F formats each batch; GO stays on its own line; one undo restores the original.
  await setEditorText(page, 'select a,b from dbo.t where x=1\nGO\nselect 2');
  await page.keyboard.press('Meta+Shift+F');
  await expect
    .poll(() => editorText(page))
    .toBe(
      ['SELECT', '    a,', '    b', 'FROM', '    dbo.t', 'WHERE', '    x = 1', 'GO', 'SELECT', '    2', ''].join('\n'),
    );
  await page.keyboard.press('Meta+Z');
  await expect.poll(() => editorText(page)).toBe('select a,b from dbo.t where x=1\nGO\nselect 2');

  await page.keyboard.press('Meta+ArrowDown');
  await page.keyboard.press('Meta+Shift+ArrowLeft');
  await page.keyboard.press('Meta+Shift+F');
  await expect.poll(() => editorText(page)).toBe('select a,b from dbo.t where x=1\nGO\nSELECT\n    2');
  await page.keyboard.press('Meta+Z');
  await expect.poll(() => editorText(page)).toBe('select a,b from dbo.t where x=1\nGO\nselect 2');

  // Keybinding ownership while the editor is focused (ADR 0005): keys Monaco handles call
  // preventDefault, so the native menu accelerator does NOT fire as well; app-level keys must stay
  // unhandled so the menu receives them. (Playwright keys reach only the renderer, never the menu.)
  await page.evaluate(() => {
    const log: Record<string, boolean> = {};
    (window as unknown as { __keys: typeof log }).__keys = log;
    // Capture phase (Monaco stops propagation of keys it handles); read the outcome after dispatch.
    window.addEventListener(
      'keydown',
      (e) => {
        if (/(Meta|Alt|Shift)(Left|Right)$/.test(e.code)) return;
        const name = `${e.metaKey ? 'Meta+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.code}`;
        setTimeout(() => (log[name] = e.defaultPrevented), 0);
      },
      true,
    );
  });
  const leftForMenu = [
    'Meta+KeyB',
    'Meta+KeyN',
    'Meta+KeyO',
    'Meta+KeyS',
    'Meta+Shift+KeyS',
    'Meta+KeyW',
    'Meta+Comma',
  ];
  const handledByEditor = ['Meta+Period', 'Meta+Shift+KeyF', 'Alt+KeyZ', 'Meta+Alt+Equal', 'Meta+Enter', 'F5'];
  for (const key of [...leftForMenu, ...handledByEditor]) {
    await editorLines(page).click();
    await page.keyboard.press(key);
    // Run without a connection opens the connection picker; close it before the next key.
    if (await page.getByTestId('connection-menu').isVisible()) await page.keyboard.press('Escape');
  }
  const readKeys = () => page.evaluate(() => (window as unknown as { __keys: Record<string, boolean> }).__keys);
  await expect.poll(async () => 'F5' in (await readKeys())).toBe(true);
  const prevented = await readKeys();
  for (const key of leftForMenu) expect(prevented[key], key).toBe(false);
  for (const key of handledByEditor) expect(prevented[key], key).toBe(true);
  // Undo the word wrap / font size changes made above.
  await editorLines(page).click();
  await page.keyboard.press('Alt+KeyZ');
  await page.keyboard.press('Meta+Alt+Minus');

  // Find widget (Cmd+F inside the editor) and word wrap (Alt+Z) work while focused.
  await page.keyboard.press('Meta+F');
  await expect(page.locator('.find-widget.visible')).toBeVisible();
  await page.keyboard.press('Escape');
  expect(app!.consoleErrors.filter((e) => !/Autofill/.test(e))).toEqual([]);
});

test('renders non-ASCII text in strings and comments without confusable-character boxes', async () => {
  const { page } = await start();
  const sql = [
    '-- Status – shipping (en dash in a comment)',
    "SELECT N'Open order – needs shipping' AS note,",
    "       N'Café 🚚 取消 مرحبا' AS mixed,",
    "       N'Ελληνικά — Кириллица' AS scripts;",
    'SELECT 1 –1 AS confusable_in_code;',
  ].join('\n');
  await setEditorText(page, sql);
  await page.keyboard.press('Meta+ArrowUp');
  await page.mouse.move(0, 0);
  await expect(editorLines(page)).toContainText('取消');
  // Monaco boxes confusable characters (.unicode-highlight): only the en dash used as an operator in code.
  await expect(page.getByTestId('sql-editor').locator('.unicode-highlight')).toHaveCount(1);
  await app!.screenshot('m4-editor-unicode-dark');
  await setTheme(page, 'light');
  await app!.screenshot('m4-editor-unicode-light');
  expect(app!.consoleErrors).toEqual([]);
});

test('opens and saves .sql files only through dialogs, and restores tabs after relaunch', async () => {
  let current = await start();
  const { page } = current;
  const original = join(filesDir, 'report.sql');
  await writeFile(original, '\ufeffSELECT 1 AS from_disk;\n');

  // Open: the untouched empty tab is reused; BOM stripped.
  await stubOpenDialog(current, original);
  await clickMenu(current, 'File', 'Open…');
  await expect(tab(page, 'report.sql')).toBeVisible();
  await expect(tabs(page)).toHaveCount(1);
  await expect.poll(() => editorText(page)).toBe('SELECT 1 AS from_disk;\n');

  // Opening the same file again focuses the existing tab.
  await page.getByRole('button', { name: 'New query' }).click();
  await clickMenu(current, 'File', 'Open…');
  await expect(tab(page, 'report.sql')).toHaveAttribute('aria-selected', 'true');
  await expect(tabs(page)).toHaveCount(2);

  // Edit + Save writes the same path atomically and clears the dirty marker.
  await setEditorText(page, 'SELECT 2 AS edited;\n');
  await expect(tab(page, 'report.sql')).toHaveAttribute('data-dirty', 'true');
  await clickMenu(current, 'File', 'Save');
  await expect(tab(page, 'report.sql')).not.toHaveAttribute('data-dirty', 'true');
  expect(await readFile(original, 'utf8')).toBe('SELECT 2 AS edited;\n');

  // Save as on the untitled tab: native save dialog, then the tab is titled by the file.
  await tab(page, 'Query 1').click();
  await setEditorText(page, 'SELECT 3 AS saved_as;');
  const savedAs = join(filesDir, 'nightly.sql');
  await stubSaveDialog(current, savedAs);
  await clickMenu(current, 'File', 'Save As…');
  await expect(tab(page, 'nightly.sql')).toBeVisible();
  expect(await readFile(savedAs, 'utf8')).toBe('SELECT 3 AS saved_as;');

  // The renderer cannot write a path the user never chose.
  const denied = await page.evaluate(
    (p) => window.sqlStudio.invoke('query-editor:saveFile', { path: p, text: 'oops' }),
    join(filesDir, 'not-chosen.sql'),
  );
  expect(denied).toMatchObject({ ok: false, error: { code: 'file_not_allowed' } });
  const unreadable = await page.evaluate(() =>
    window.sqlStudio.invoke('query-editor:readFile', { path: '/etc/hosts' }),
  );
  expect(unreadable).toEqual({ ok: true, value: null });

  // Unsaved untitled text is NOT persisted by default.
  await page.getByRole('button', { name: 'New query' }).click();
  await page.keyboard.insertText('SELECT 4 AS unsaved;');
  await tab(page, 'Query 1').dblclick();
  await page.getByRole('textbox', { name: 'Tab name' }).fill('Scratch');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(800);
  const workspace = await readFile(join(userDataDir, 'workspace.json'), 'utf8');
  expect(workspace).not.toContain('SELECT 4');
  expect(workspace).toContain('Scratch');

  current = await relaunch();
  expect(await tabTitles(current.page)).toEqual(['report.sql', 'nightly.sql', 'Scratch']);
  await expect(tab(current.page, 'Scratch')).toHaveAttribute('aria-selected', 'true');
  expect((await editorText(current.page)).trim()).toBe('');
  await tab(current.page, 'report.sql').click();
  await expect.poll(() => editorText(current.page)).toBe('SELECT 2 AS edited;\n');

  // Opt in: unsaved text survives a relaunch.
  await current.page.evaluate(() => window.sqlStudio.invoke('settings:update', { restoreUnsavedText: true }));
  await tab(current.page, 'Scratch').click();
  await editorLines(current.page).click();
  await current.page.keyboard.insertText('SELECT 5 AS restored;');
  await current.page.waitForTimeout(800);
  current = await relaunch();
  await expect.poll(() => editorText(current.page)).toBe('SELECT 5 AS restored;');
  await expect(tab(current.page, 'Scratch')).toHaveAttribute('data-dirty', 'true');
});

test('a double Save press on an untitled tab asks for a file once', async () => {
  const current = await start();
  const { page } = current;
  const target = join(filesDir, 'once.sql');
  await current.electronApp.evaluate(({ dialog }, p) => {
    const g = globalThis as { saveDialogs?: number };
    g.saveDialogs = 0;
    dialog.showSaveDialog = (async () => {
      g.saveDialogs = (g.saveDialogs ?? 0) + 1;
      await new Promise((r) => setTimeout(r, 200)); // the sheet takes a moment to appear
      return { canceled: false, filePath: p };
    }) as never;
  }, target);
  await setEditorText(page, 'SELECT 1 AS saved_once;');
  await current.electronApp.evaluate(({ Menu }) => {
    const file = Menu.getApplicationMenu()?.items.find((i) => i.label === 'File')?.submenu;
    const save = file?.items.find((i) => i.label === 'Save');
    save?.click();
    save?.click();
  });
  await expect(tab(page, 'once.sql')).toBeVisible();
  await expect(tab(page, 'once.sql')).not.toHaveAttribute('data-dirty', 'true');
  await page.waitForTimeout(500);
  expect(await current.electronApp.evaluate(() => (globalThis as { saveDialogs?: number }).saveDialogs)).toBe(1);
  expect(await readFile(target, 'utf8')).toBe('SELECT 1 AS saved_once;');
});

test('a double Open press shows one Open dialog', async () => {
  const current = await start();
  const target = join(filesDir, 'open-once.sql');
  await writeFile(target, 'SELECT 1 AS opened_once;');
  await current.electronApp.evaluate(({ dialog }, p) => {
    const g = globalThis as { openDialogs?: number };
    g.openDialogs = 0;
    dialog.showOpenDialog = (async () => {
      g.openDialogs = (g.openDialogs ?? 0) + 1;
      await new Promise((r) => setTimeout(r, 200)); // the sheet takes a moment to appear
      return { canceled: false, filePaths: [p] };
    }) as never;
  }, target);
  await current.electronApp.evaluate(({ Menu }) => {
    const file = Menu.getApplicationMenu()?.items.find((i) => i.label === 'File')?.submenu;
    const open = file?.items.find((i) => i.label === 'Open…');
    open?.click();
    open?.click();
  });
  await expect(tab(current.page, 'open-once.sql')).toBeVisible();
  await current.page.waitForTimeout(500);
  expect(await current.electronApp.evaluate(() => (globalThis as { openDialogs?: number }).openDialogs)).toBe(1);
});

test('Save as onto a file open in another tab leaves no stale clean tab claiming that file', async () => {
  const current = await start();
  const { page } = current;
  const shared = join(filesDir, 'shared.sql');
  await writeFile(shared, 'SELECT 1 AS old_text;');
  await stubOpenDialog(current, shared);
  await clickMenu(current, 'File', 'Open…');
  await expect(tab(page, 'shared.sql')).toBeVisible();

  await page.getByRole('button', { name: 'New query' }).click();
  await page.keyboard.insertText('SELECT 2 AS new_text;');
  await stubSaveDialog(current, shared); // the native dialog already asked "Replace?"
  await clickMenu(current, 'File', 'Save As…');
  await expect.poll(() => readFile(shared, 'utf8')).toBe('SELECT 2 AS new_text;');

  // Exactly one clean tab is backed by the file, and it shows the file's text.
  await expect(tab(page, 'shared.sql')).toHaveCount(1);
  await expect(tab(page, 'shared.sql')).not.toHaveAttribute('data-dirty', 'true');
  await clickMenu(current, 'File', 'Open…');
  await expect(tab(page, 'shared.sql')).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => editorText(page)).toBe('SELECT 2 AS new_text;');
  // The other tab keeps its old text as unsaved changes instead of silently claiming the file.
  const other = tabs(page).first();
  await other.click();
  await expect.poll(() => editorText(page)).toBe('SELECT 1 AS old_text;');
  await expect(other).toHaveAttribute('data-dirty', 'true');
});

test.describe('with the test SQL Server', () => {
  test.skip(!dbConfigured, 'No test SQL Server configured (.env.test.local missing or incomplete)');

  async function saveProfile(page: Page, profile: Record<string, unknown>): Promise<string> {
    const res = await page.evaluate((input) => window.sqlStudio.invoke('connections:save', input as never), {
      profile: {
        server: db.server,
        port: db.port,
        authType: 'sql',
        username: db.user,
        trustServerCertificate: db.trustCert,
        defaultDatabase: db.database,
        rememberPassword: true,
        ...profile,
      },
      password: db.password,
    });
    if (!res.ok) throw new Error(res.error.message);
    return (res.value as { id: string }).id;
  }

  async function connect(page: Page, id: string): Promise<void> {
    const res = await page.evaluate((i) => window.sqlStudio.invoke('connections:connect', { id: i }), id);
    if (!res.ok) throw new Error(res.error.message);
  }

  async function waitIdle(page: Page): Promise<void> {
    await expect(page.getByTestId('status-duration')).toBeVisible();
    await expect(page.getByTestId('status-execution')).toHaveCount(0);
  }

  async function chooseConnection(page: Page, name: string): Promise<void> {
    await page.getByTestId('connection-chip').click();
    await page
      .getByTestId('connection-menu')
      .getByRole('menuitem', { name: new RegExp(name) })
      .click();
    await expect(page.getByTestId('connection-chip')).toContainText(name);
  }

  test('runs with Cmd+Enter once per press, keeps each tab on its own context, and confirms production', async () => {
    const { page } = await start();
    const devId = await saveProfile(page, { name: 'Dev server', environment: 'development' });
    await saveProfile(page, { name: 'Orders (production)', environment: 'production' });
    await page.reload();
    await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]');
    await connect(page, devId);

    // Run without a connection opens the connection picker instead of guessing.
    await setEditorText(page, 'SELECT 1;');
    await page.getByTestId('run-button').click();
    await expect(page.getByTestId('connection-menu')).toBeVisible();
    await page.keyboard.press('Escape');

    await chooseConnection(page, 'Dev server');
    await expect(page.getByTestId('database-chip')).toContainText(db.database);
    await expect(page.getByTestId('titlebar-context')).toContainText('Dev server');
    // The command registry drops the same command from a different source within 100 ms (menu +
    // editor double-fire guard); Playwright is faster than that after the Run click above.
    await page.waitForTimeout(150);

    // One Cmd+Enter = one execution: a session temp table counts executions.
    await setEditorText(page, 'CREATE TABLE #runs (n int);');
    await page.keyboard.press('Meta+Enter');
    await waitIdle(page);
    await setEditorText(page, 'INSERT #runs VALUES (1);\nSELECT COUNT(*) * 1000 + 7 AS runs FROM #runs;');
    await page.keyboard.press('Meta+Enter');
    await expect(page.getByTestId('results-grid')).toContainText('1007');
    await expect(page.getByTestId('status-rows')).toHaveText('1 row');
    await expect(page.getByTestId('status-duration')).toBeVisible();
    await page.keyboard.press('F5');
    await expect(page.getByTestId('results-grid')).toContainText('2007');

    // Selection-only execution.
    await setEditorText(page, "SELECT 'not this';\nSELECT 'only the selection' AS picked;");
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.press('Shift+Home');
    await page.keyboard.press('Meta+Enter');
    await expect(page.getByTestId('results-grid')).toContainText('only the selection');
    await expect(page.getByTestId('results-grid')).not.toContainText('not this');

    // Clicking a SQL error in Messages jumps to the editor line (revealEditorLine).
    await setEditorText(page, 'SELECT 1;\nGO\nSELECT 2;\nSELECT * FROM dbo.no_such_table_m4;');
    await page.keyboard.press('Meta+ArrowUp');
    await page.keyboard.press('Meta+Enter');
    await page.getByTestId('messages-tab').click();
    const error = page.locator('button[data-testid="message-line"][data-kind="error"]');
    await expect(error).toContainText('no_such_table_m4');
    await error.click();
    await expect(page.getByTestId('status-cursor')).toHaveText('Ln 4, Col 1');
    await expect(page.locator('.sqlstudio-line-flash')).toHaveCount(1);

    // Schema-aware completion: columns after an alias resolved from the statement's FROM clause.
    await setEditorText(page, 'SELECT \nFROM sales.Orders AS o');
    await page.keyboard.press('Meta+ArrowUp');
    await page.keyboard.press('End');
    await page.keyboard.type('o.');
    const suggest = page.locator('.suggest-widget');
    await expect(suggest).toBeVisible();
    await expect(suggest).toContainText('OrderDate');
    await expect(suggest).toContainText('ShippedAt');
    await app!.screenshot('m4-editor-completion');
    await page.keyboard.press('Escape');

    // USE in a script moves the tab's live database; the database selector moves it back.
    await setEditorText(page, 'USE master;');
    await page.keyboard.press('Meta+Enter');
    await expect(page.getByTestId('database-chip')).toContainText('master');
    await expect(page.getByTestId('status-database')).toHaveText('master');
    await page.getByTestId('database-chip').click();
    await page.getByTestId('database-menu').getByRole('menuitem', { name: db.database, exact: true }).click();
    await expect(page.getByTestId('database-chip')).toContainText(db.database);
    await setEditorText(page, 'SELECT DB_NAME() AS current_db;');
    await page.keyboard.press('Meta+Enter');
    await expect(page.getByTestId('results-grid')).toContainText(db.database);

    // A second tab gets its own context; switching tabs never changes either one.
    await page.getByRole('button', { name: 'New query' }).click();
    await expect(page.getByTestId('connection-chip')).toContainText('Dev server');
    await chooseConnection(page, 'Orders');
    await expect(page.getByTestId('run-button')).toHaveText('Run on production');
    await expect(page.getByTestId('status-environment')).toHaveText('Production');
    await tab(page, 'Query 1').click();
    await expect(page.getByTestId('connection-chip')).toContainText('Dev server');
    await expect(page.getByTestId('run-button')).toHaveText('Run');
    await tab(page, 'Query 2').click();
    await expect(page.getByTestId('connection-chip')).toContainText('Orders (production)');

    // Production confirmation: Cancel runs nothing; confirming runs.
    await setEditorText(page, "SELECT 'prod check' AS env;\nSELECT 2;\nSELECT 3;\nSELECT 4;");
    await page.keyboard.press('Meta+Enter');
    const confirm = page.getByTestId('production-prompt');
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText('Run on Orders (production)?');
    await expect(confirm.getByTestId('production-preview')).toContainText("SELECT 'prod check' AS env;");
    await expect(confirm).toContainText('1 more line');
    await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
    for (const theme of ['dark', 'light'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(250); // let ≤120 ms colour transitions settle
      for (const [w, h] of SIZES) {
        await app!.setViewport(w, h);
        await app!.screenshot(`m4-production-run-confirm-${theme}-${w}x${h}`);
      }
    }
    await app!.setViewport(1280, 800);
    await setTheme(page, 'dark');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByTestId('results-grid')).toHaveCount(0);

    await page.getByTestId('run-button').click();
    await page.getByTestId('production-prompt').getByRole('button', { name: 'Run on production' }).click();
    await expect(page.getByTestId('results-grid')).toContainText('prod check');
    await page.mouse.move(0, 0);
    for (const theme of ['dark', 'light'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(250); // let ≤120 ms colour transitions settle
      for (const [w, h] of SIZES) {
        await app!.setViewport(w, h);
        await app!.screenshot(`m4-production-indicators-${theme}-${w}x${h}`);
      }
    }
    expect(app!.consoleErrors.filter((e) => !/Autofill/.test(e))).toEqual([]);
  });

  test('closing a tab with an open transaction warns before rolling back', async () => {
    const { page } = await start();
    const devId = await saveProfile(page, { name: 'Dev server', environment: 'development' });
    await page.reload();
    await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]');
    await connect(page, devId);
    await chooseConnection(page, 'Dev server');
    await setEditorText(page, 'BEGIN TRANSACTION;');
    await page.keyboard.press('Meta+Enter');
    await waitIdle(page);
    await page.getByRole('button', { name: 'New query' }).click();
    await tab(page, 'Query 1').click();

    await clickMenu(app!, 'File', 'Close Tab');
    await page.getByTestId('unsaved-prompt').getByRole('button', { name: 'Don’t save' }).click();
    const warning = page.getByTestId('open-transaction-prompt');
    await expect(warning).toContainText('has an open transaction (1)');
    await app!.screenshot('m4-editor-open-transaction');
    await warning.getByRole('button', { name: 'Cancel' }).click();
    expect(await tabTitles(page)).toEqual(['Query 1', 'Query 2']);

    await clickMenu(app!, 'File', 'Close Tab');
    await page.getByTestId('unsaved-prompt').getByRole('button', { name: 'Don’t save' }).click();
    await page.getByTestId('open-transaction-prompt').getByRole('button', { name: 'Close and roll back' }).click();
    expect(await tabTitles(page)).toEqual(['Query 2']);
  });
});
