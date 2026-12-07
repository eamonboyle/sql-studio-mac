/**
 * Shared building blocks for the acceptance, visual and demo-video specs: test-server settings from
 * .env.test.local (the password is only ever sent to the app, never logged), connection/editor helpers,
 * and native dialog stubs. Additive: existing specs keep their own local copies.
 */
import { expect, type Page } from '@playwright/test';
import { config } from 'dotenv';
import { join } from 'node:path';
import { ROOT, setTheme, type LaunchedApp } from './app';

config({ path: join(ROOT, '.env.test.local'), quiet: true });

export const testEnv = {
  server: process.env.SQLSTUDIO_TEST_SERVER ?? 'localhost',
  port: process.env.SQLSTUDIO_TEST_PORT ?? '1433',
  user: process.env.SQLSTUDIO_TEST_USER ?? '',
  password: process.env.SQLSTUDIO_TEST_PASSWORD ?? '',
  database: process.env.SQLSTUDIO_TEST_DATABASE ?? 'sqlstudio_test',
  trustCert: process.env.SQLSTUDIO_TEST_TRUST_CERT === '1',
};
export const dbConfigured = Boolean(process.env.SQLSTUDIO_TEST_DATABASE && testEnv.user && testEnv.password);
export const VERIFICATION_DIR = join(ROOT, 'artifacts/verification');
export const TMP_ROOT = join(VERIFICATION_DIR, 'tmp');

export async function invoke<T>(page: Page, channel: string, input?: unknown): Promise<T> {
  const res = await page.evaluate(([c, i]) => window.sqlStudio.invoke(c as never, i), [channel, input] as const);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value as T;
}

export async function saveProfile(
  page: Page,
  profile: Record<string, unknown>,
  password: string | undefined = testEnv.password,
): Promise<{ id: string }> {
  return invoke(page, 'connections:save', {
    profile: {
      server: testEnv.server,
      port: Number(testEnv.port),
      authType: 'sql',
      username: testEnv.user,
      trustServerCertificate: testEnv.trustCert,
      ...profile,
    },
    password,
  });
}

export const connectionRow = (page: Page, name: string) =>
  page.getByTestId('connection-row').filter({ has: page.getByText(name, { exact: true }) });

export const node = (page: Page, label: string) => page.locator(`[data-testid="explorer-node"][aria-label="${label}"]`);

export async function expandNode(page: Page, label: string): Promise<void> {
  const n = node(page, label);
  if ((await n.getAttribute('aria-expanded')) !== 'true') await n.getByTestId('explorer-chevron').click();
  await expect(n).toHaveAttribute('aria-expanded', 'true');
}

export async function connectAndExpand(page: Page, name: string): Promise<void> {
  const row = connectionRow(page, name);
  if ((await row.getAttribute('data-connection-state')) !== 'connected') await row.dblclick();
  await expect(row).toHaveAttribute('data-connection-state', 'connected');
  if ((await row.getAttribute('aria-expanded')) !== 'true') await row.dblclick();
  await expect(row).toHaveAttribute('aria-expanded', 'true');
}

export const editorLines = (page: Page) => page.getByTestId('sql-editor').locator('.view-lines');

/** Replaces the editor text (insertText avoids auto-closing/auto-indent while typing). */
export async function setEditorText(page: Page, text: string): Promise<void> {
  await editorLines(page).click();
  await page.keyboard.press('Meta+A');
  await page.keyboard.insertText(text);
  await page.keyboard.press('Escape');
}

export async function editorText(page: Page): Promise<string> {
  const text = await editorLines(page).evaluate((el) =>
    [...el.querySelectorAll('.view-line')]
      .map((line) => ({ top: parseFloat((line as HTMLElement).style.top), text: line.textContent ?? '' }))
      .sort((a, b) => a.top - b.top)
      .map((l) => l.text)
      .join('\n'),
  );
  return text.replace(/\u00a0/g, ' ');
}

/** Replaces the editor text via the clipboard: like a real paste it keeps indentation exactly as given. */
export async function pasteEditorText(a: LaunchedApp, text: string): Promise<void> {
  await a.electronApp.evaluate(({ clipboard }, t) => clipboard.writeText(t), text);
  await editorLines(a.page).click();
  await a.page.keyboard.press('Meta+A');
  await a.page.keyboard.press('Meta+V');
  await a.page.keyboard.press('Escape');
}

/** Pastes `sql` (see pasteEditorText), runs it with Cmd+Enter and waits for the execution to finish. */
export async function runSqlPasted(a: LaunchedApp, sql: string, timeout = 60_000): Promise<void> {
  const panel = a.page.getByTestId('results-panel');
  const before = await panel.getAttribute('data-execution-id');
  await pasteEditorText(a, sql);
  await a.page.keyboard.press('Meta+Enter');
  await expect(panel).not.toHaveAttribute('data-execution-id', before ?? '');
  await expect(panel).toHaveAttribute('data-status', /^(completed|failed|cancelled)$/, { timeout });
}

/** Replaces the editor text, runs it (Cmd+Enter) and waits for the execution to finish. */
export async function runSql(page: Page, sql: string, timeout = 60_000): Promise<void> {
  const panel = page.getByTestId('results-panel');
  const before = await panel.getAttribute('data-execution-id');
  await setEditorText(page, sql);
  await page.keyboard.press('Meta+Enter');
  await expect(panel).not.toHaveAttribute('data-execution-id', before ?? '');
  await expect(panel).toHaveAttribute('data-status', /^(completed|failed|cancelled)$/, { timeout });
}

export async function stubSaveDialog(a: LaunchedApp, filePath: string | null): Promise<void> {
  await a.electronApp.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = (async () =>
      p ? { canceled: false, filePath: p } : { canceled: true, filePath: '' }) as never;
  }, filePath);
}

/** Clicks a native menu item by label (recursive), the same path as an accelerator. */
export async function clickMenuItem(a: LaunchedApp, label: string): Promise<void> {
  await a.electronApp.evaluate(({ Menu }, wanted) => {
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

export const clipboardText = (a: LaunchedApp) => a.electronApp.evaluate(({ clipboard }) => clipboard.readText());

export async function openSettings(a: LaunchedApp, section: 'appearance' | 'sql' | 'privacy' | 'about' = 'appearance') {
  const dialog = a.page.getByTestId('settings-dialog');
  if (!(await dialog.isVisible())) {
    await clickMenuItem(a, 'Settings…');
    await expect(dialog).toBeVisible();
  }
  await a.page.getByTestId(`settings-nav-${section}`).click();
  return dialog;
}

export async function newQueryOnDatabase(page: Page, database = testEnv.database): Promise<void> {
  await node(page, database).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New query' }).click();
  await expect(page.getByTestId('sql-editor')).toBeVisible();
}

export async function setSize(a: LaunchedApp, width: number, height: number, theme?: 'dark' | 'light'): Promise<void> {
  await a.setViewport(width, height);
  if (theme) await setTheme(a.page, theme);
  await a.page.waitForTimeout(250);
}
