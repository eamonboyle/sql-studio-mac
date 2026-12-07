/**
 * Process environment + filesystem locations. Call `configureEnvironment()` before app 'ready'.
 *
 *   SQLSTUDIO_USER_DATA_DIR  override userData (e2e isolation)
 *   SQLSTUDIO_E2E=1          test mode: mock keychain for safeStorage, never opens external URLs
 *   SQLSTUDIO_E2E_SHOW=0     keep the window hidden (still painted) so tests don't steal focus
 *
 * These are honoured ONLY in unpackaged builds: a packaged app must never be switched to a mock
 * keychain (which would weaken saved-password encryption) by an environment variable.
 */
import { app } from 'electron';
import { mkdirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

export interface AppEnvironment {
  isDev: boolean;
  isE2E: boolean;
  showWindow: boolean;
  devServerUrl: string | undefined;
}

export interface AppPaths {
  userData: string;
  logs: string;
  rendererIndex: string;
  preload: string;
}

export function configureEnvironment(): AppEnvironment {
  const env = process.env;
  const testable = !app.isPackaged;
  const isE2E = testable && env.SQLSTUDIO_E2E === '1';
  const override = testable ? env.SQLSTUDIO_USER_DATA_DIR : undefined;
  if (override) {
    const dir = isAbsolute(override) ? override : resolve(override);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    app.setPath('userData', dir);
    app.setPath('sessionData', join(dir, 'session'));
  }
  if (isE2E) {
    // Lets safeStorage encrypt without a Keychain prompt in automated runs.
    app.commandLine.appendSwitch('use-mock-keychain');
  }
  const devServerUrl = !app.isPackaged ? env.ELECTRON_RENDERER_URL : undefined;
  return {
    isDev: !app.isPackaged && Boolean(devServerUrl),
    isE2E,
    showWindow: !(isE2E && env.SQLSTUDIO_E2E_SHOW === '0'),
    devServerUrl,
  };
}

export function resolvePaths(mainDir: string): AppPaths {
  const userData = app.getPath('userData');
  return {
    userData,
    logs: join(userData, 'logs'),
    rendererIndex: join(mainDir, '../renderer/index.html'),
    preload: join(mainDir, '../preload/index.cjs'),
  };
}
