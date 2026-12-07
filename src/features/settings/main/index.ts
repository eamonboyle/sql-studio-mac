/**
 * settings - main process. Persists settings.json and applies app-level effects
 * (native theme, window background, zoom).
 */
import { nativeTheme } from 'electron';
import type { MainContext } from '@app/main/context';
import type { JsonStorage } from '@app/main/storage';
import {
  DEFAULT_SETTINGS,
  SETTINGS_VERSION,
  mergeSettings,
  migrateSettings,
  settingsChanged,
  settingsGet,
  settingsUpdate,
  type Settings,
} from '../contracts';

export const SETTINGS_FILE = 'settings.json';

/** Window background per theme, matching --bg-app in tokens.css (avoids a white flash). */
export const WINDOW_BACKGROUND = { dark: '#141619', light: '#F7F8FA' } as const;

export async function loadSettings(storage: JsonStorage): Promise<Settings> {
  const result = await storage.readJson(SETTINGS_FILE, {
    version: SETTINGS_VERSION,
    fallback: () => ({ ...DEFAULT_SETTINGS }),
    parse: (data) => migrateSettings(data),
  });
  return result.data;
}

/** Background for the effective theme. Set nativeTheme.themeSource first. */
export function windowBackground(): string {
  return nativeTheme.shouldUseDarkColors ? WINDOW_BACKGROUND.dark : WINDOW_BACKGROUND.light;
}

/** Applies settings that live in the main process. Safe to call repeatedly. */
export function applySettingsEffects(settings: Settings, ctx: Pick<MainContext, 'getMainWindow'>): void {
  nativeTheme.themeSource = settings.theme;
  const win = ctx.getMainWindow();
  if (win && !win.isDestroyed()) {
    win.setBackgroundColor(windowBackground());
    win.webContents.setZoomFactor(settings.appZoom);
  }
}

export async function registerSettingsIpc(ctx: MainContext): Promise<void> {
  let current = await loadSettings(ctx.storage);
  applySettingsEffects(current, ctx);

  ctx.handle(settingsGet, () => current);

  // Updates run one at a time: each patch merges into the result of the previous one (a field committed
  // on blur and the control clicked next arrive together; merging both into the same base lost one).
  let queue: Promise<unknown> = Promise.resolve();
  ctx.handle(settingsUpdate, (patch) => {
    const run = queue.then(async () => {
      const next = mergeSettings(current, patch);
      await ctx.storage.writeJsonAtomic(SETTINGS_FILE, next, SETTINGS_VERSION);
      current = next;
      applySettingsEffects(current, ctx);
      ctx.emit(settingsChanged, current);
      ctx.log.info('settings.updated', { keys: Object.keys(patch).join(',') });
      return current;
    });
    queue = run.catch(() => undefined);
    return run;
  });
}
