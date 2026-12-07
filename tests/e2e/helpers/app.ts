/**
 * Reusable Electron launcher for e2e tests.
 *
 *   const app = await launchApp();
 *   await app.setViewport(1280, 800);
 *   await app.screenshot('m1-shell-dark');
 *   await app.close();
 *
 * Every launch gets a fresh userData dir (SQLSTUDIO_USER_DATA_DIR) and runs hidden
 * (SQLSTUDIO_E2E_SHOW=0, still painted) so tests never steal focus. Set SQLSTUDIO_E2E_SHOW=1
 * in your shell to watch.
 */
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const ROOT = resolve(import.meta.dirname, '../../..');
export const SCREENSHOT_DIR = join(ROOT, 'artifacts/verification/screenshots');

export interface LaunchedApp {
  electronApp: ElectronApplication;
  page: Page;
  userDataDir: string;
  /** Sets the window CONTENT size (CSS px) - deterministic screenshots regardless of display. */
  setViewport(width: number, height: number): Promise<void>;
  /** Saves artifacts/verification/screenshots/<name>.png (CSS-pixel size) and returns the path. */
  screenshot(name: string): Promise<string>;
  /** Renderer console errors captured since launch. */
  consoleErrors: string[];
  /** Any non-file:/data:/blob:/devtools: request the renderer attempted (should stay empty). */
  externalRequests: string[];
  close(): Promise<void>;
}

export interface LaunchOptions {
  /** Reuse a userData dir (e.g. to test persistence across relaunches). */
  userDataDir?: string;
  env?: Record<string, string>;
  /** Keep the userData dir after close (default: removed unless provided by the caller). */
  keepUserData?: boolean;
  /** Records the app window to a .webm in `dir` (Playwright recordVideo). */
  recordVideo?: { dir: string; size: { width: number; height: number } };
}

export async function launchApp(options: LaunchOptions = {}): Promise<LaunchedApp> {
  const userDataDir = options.userDataDir ?? (await mkdtemp(join(tmpdir(), 'sqlstudio-e2e-')));
  const electronApp = await electron.launch({
    args: [join(ROOT, 'out/main/index.js')],
    cwd: ROOT,
    ...(options.recordVideo ? { recordVideo: options.recordVideo } : {}),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ELECTRON_RENDERER_URL: '',
      SQLSTUDIO_E2E: '1',
      SQLSTUDIO_E2E_SHOW: process.env.SQLSTUDIO_E2E_SHOW ?? '0',
      SQLSTUDIO_USER_DATA_DIR: userDataDir,
      ...options.env,
    },
  });
  const page = await electronApp.firstWindow();
  const consoleErrors: string[] = [];
  const externalRequests: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));
  page.on('request', (req) => {
    if (!/^(file|data|blob|devtools|chrome-extension):/.test(req.url())) externalRequests.push(req.url());
  });
  await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]');

  return {
    electronApp,
    page,
    userDataDir,
    consoleErrors,
    externalRequests,
    async setViewport(width, height) {
      await electronApp.evaluate(
        ({ BrowserWindow }, size) => {
          const win = BrowserWindow.getAllWindows()[0];
          win?.setContentSize(size.width, size.height);
        },
        { width, height },
      );
      await page.waitForFunction((size) => window.innerWidth === size.width && window.innerHeight === size.height, {
        width,
        height,
      });
    },
    async screenshot(name) {
      await mkdir(SCREENSHOT_DIR, { recursive: true });
      const path = join(SCREENSHOT_DIR, `${name}.png`);
      // Let layout/fonts/Monaco settle after any change.
      await page.evaluate(() =>
        document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => r(null)))),
      );
      await page.screenshot({ path, scale: 'css' });
      return path;
    },
    async close() {
      await electronApp.close();
      if (!options.userDataDir && !options.keepUserData) await rm(userDataDir, { recursive: true, force: true });
    },
  };
}

/** Sets the theme through the real settings IPC (same path as the Settings dialog). */
export async function setTheme(page: Page, theme: 'dark' | 'light' | 'system'): Promise<void> {
  await page.evaluate(async (t) => {
    const res = await window.sqlStudio.invoke('settings:update', { theme: t });
    if (!res.ok) throw new Error(res.error.message);
  }, theme);
  if (theme !== 'system') await page.waitForFunction((t) => document.documentElement.dataset.theme === t, theme);
}
