/**
 * Keyboard-only core loop through the real built app and the real test SQL Server: F6 pane cycling,
 * explorer arrows, Shift+F10 context menu, Select top N, results grid selection + copy, tab strip
 * roving focus. The core loop uses no mouse input after launch.
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, setTheme, type LaunchedApp } from './helpers/app';
import { TMP_ROOT, clickMenuItem, clipboardText, dbConfigured, node, saveProfile, testEnv } from './helpers/workflow';

test.skip(!dbConfigured, 'No test SQL Server configured (.env.test.local missing or incomplete)');

let app: LaunchedApp | undefined;
let userDataDir: string;

test.beforeEach(async () => {
  await mkdir(TMP_ROOT, { recursive: true });
  userDataDir = await mkdtemp(join(TMP_ROOT, 'e2e-keyboard-'));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(userDataDir, { recursive: true, force: true });
});

/** The pane (data-pane) holding focus, or null. */
const focusedPane = (page: Page) =>
  page.evaluate(() => document.activeElement?.closest<HTMLElement>('[data-pane]')?.dataset.pane ?? null);

const focusedLabel = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? null);

/** Presses ArrowDown until the focused explorer row has `label` (the shared server lists other databases too). */
async function arrowDownTo(page: Page, label: string): Promise<void> {
  for (let i = 0; i < 40 && (await focusedLabel(page)) !== label; i++) await page.keyboard.press('ArrowDown');
  expect(await focusedLabel(page)).toBe(label);
}

test('runs the core loop from the keyboard alone', async () => {
  app = await launchApp({ userDataDir });
  const { page } = app;
  await app.setViewport(1280, 800);
  await setTheme(page, 'dark');
  await saveProfile(page, { name: 'Local SQL Server', environment: 'development', rememberPassword: true });
  await page.reload();
  await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]');

  // F6 from nowhere lands in the explorer, on the connection row; Enter connects, Right expands.
  await page.keyboard.press('F6');
  await expect.poll(() => focusedPane(page)).toBe('explorer');
  const connection = page.getByTestId('connection-row');
  await expect(connection).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(connection).toHaveAttribute('data-connection-state', 'connected');
  await page.keyboard.press('ArrowRight');
  await expect(connection).toHaveAttribute('aria-expanded', 'true');

  // Arrows into the tree: Databases > sqlstudio_test > Tables > sales.Orders.
  await page.keyboard.press('ArrowDown');
  await expect(node(page, 'Databases')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(node(page, testEnv.database)).toBeVisible();
  await arrowDownTo(page, testEnv.database);
  await page.keyboard.press('ArrowRight');
  await expect(node(page, 'Tables')).toBeVisible();
  await arrowDownTo(page, 'Tables');
  await page.keyboard.press('ArrowRight');
  await expect(node(page, 'sales.Orders')).toBeVisible();
  await arrowDownTo(page, 'sales.Orders');
  await app.screenshot('k10-keyboard-explorer');

  // Shift+F10 opens the row's context menu with its first item ("Select top N rows") focused.
  await page.keyboard.press('Shift+F10');
  const menu = page.getByTestId('explorer-menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /^Select top \d+ rows$/ }).first()).toBeFocused();
  await app.screenshot('k11-keyboard-context-menu');
  await page.keyboard.press('Enter');
  const panel = page.getByTestId('results-panel');
  await expect(panel).toHaveAttribute('data-status', 'completed', { timeout: 60_000 });
  await expect(page.getByTestId('result-tab').first()).toContainText('rows');

  // F6 cycles explorer > editor > results; the grid takes focus and arrows select from the first cell.
  const seen: Array<string | null> = [];
  for (let i = 0; i < 3 && seen.at(-1) !== 'results'; i++) {
    await page.keyboard.press('F6');
    await page.waitForTimeout(50);
    seen.push(await focusedPane(page));
  }
  expect(seen.at(-1)).toBe('results');
  const grid = page.getByTestId('results-grid');
  await expect(grid).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('ControlOrMeta+C');
  await expect(page.getByTestId('results-notice')).toHaveText('Copied 4 cells');
  const copied = await clipboardText(app);
  expect(copied.split('\n')).toHaveLength(2);
  expect(copied.split('\n')[0]!.split('\t')).toHaveLength(2);
  await app.screenshot('k12-keyboard-grid-copy');

  // Shift+F6 goes back to the editor; F6 inside Monaco moves on to the results again.
  await page.keyboard.press('Shift+F6');
  await expect.poll(() => focusedPane(page)).toBe('editor');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toBeFocused();
  await page.keyboard.press('F6');
  await expect.poll(() => focusedPane(page)).toBe('results');
  await page.keyboard.press('ControlOrMeta+2');
  await expect.poll(() => focusedPane(page)).toBe('editor');
  await page.keyboard.press('ControlOrMeta+1');
  await expect.poll(() => focusedPane(page)).toBe('explorer');
  await page.keyboard.press('ControlOrMeta+3');
  await expect.poll(() => focusedPane(page)).toBe('results');

  expect(app.consoleErrors).toEqual([]);
});

test('the tab strip is an ARIA tablist with roving focus', async () => {
  app = await launchApp({ userDataDir });
  const { page } = app;
  await app.setViewport(1280, 800);
  await setTheme(page, 'dark');
  for (let i = 0; i < 2; i++) await page.getByRole('button', { name: 'New query' }).click();
  const tabs = page.getByTestId('query-tab');
  await expect(tabs).toHaveCount(3);
  await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true');

  // Only the active tab is in the Tab order; arrows move focus without activating.
  await expect(page.locator('[data-testid="query-tab"][tabindex="0"]')).toHaveCount(1);
  await tabs.nth(2).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(tabs.nth(1)).toBeFocused();
  await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Home');
  await expect(tabs.nth(0)).toBeFocused();
  await page.keyboard.press('End');
  await expect(tabs.nth(2)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(0)).toBeFocused();
  await expect(page.locator('[data-testid="query-tab"][tabindex="0"]')).toHaveCount(1);

  // Space activates and keeps focus; Enter activates and moves to the editor.
  await page.keyboard.press('Space');
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.nth(0)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toBeFocused();

  // Delete closes the focused tab and focus stays in the strip.
  await tabs.nth(2).focus();
  await page.keyboard.press('Delete');
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(1)).toBeFocused();
  await app.screenshot('k13-keyboard-tabs');

  // Help > Keyboard Shortcuts lists the menu accelerators; F6 does nothing while it is open.
  await clickMenuItem(app, 'Keyboard Shortcuts');
  const dialog = page.getByTestId('shortcuts-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Next pane')).toBeVisible();
  await expect(dialog).toContainText('⌘1');
  await page.keyboard.press('F6');
  await expect(dialog).toBeVisible();
  await app.screenshot('k14-keyboard-shortcuts-dialog');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(app.consoleErrors).toEqual([]);
});
