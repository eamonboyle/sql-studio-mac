import { useEffect, useSyncExternalStore } from 'react';
import { useSettingsStore } from './settingsStore';

export type ResolvedTheme = 'dark' | 'light';

const query = () => window.matchMedia('(prefers-color-scheme: dark)');

function subscribe(callback: () => void): () => void {
  const mql = query();
  mql.addEventListener('change', callback);
  return () => mql.removeEventListener('change', callback);
}

/** The effective theme. 'system' follows the OS (main mirrors the setting into nativeTheme). */
export function useResolvedTheme(): ResolvedTheme {
  const preference = useSettingsStore((s) => s.settings.theme);
  const systemDark = useSyncExternalStore(subscribe, () => query().matches);
  if (preference === 'system') return systemDark ? 'dark' : 'light';
  return preference;
}

/** Sets <html data-theme>. Idempotent; children (e.g. Monaco) may call it before reading tokens. */
export function applyDocumentTheme(theme: ResolvedTheme): void {
  if (document.documentElement.dataset.theme !== theme) document.documentElement.dataset.theme = theme;
}

/** Applies the effective theme to <html data-theme>. Mount once in the app shell. */
export function useApplyTheme(): ResolvedTheme {
  const theme = useResolvedTheme();
  useEffect(() => applyDocumentTheme(theme), [theme]);
  return theme;
}
