/**
 * Restores and persists open query tabs through the workspace feature (workspace.json `tabs`).
 *
 * - Metadata (title, file path, connection context, order, active tab) is always persisted.
 * - SQL text is persisted ONLY when settings.restoreUnsavedText is on (opt-in), and only for tabs
 *   whose text isn't safely on disk (untitled or dirty).
 * - Restore never connects: tabs show their context; connecting happens when the user runs or
 *   picks a connection.
 * - File-backed tabs are re-read from disk; a file that no longer exists is skipped unless its
 *   unsaved text was persisted.
 */
import { ipc } from '@shared/ipc/renderer/client';
import { useConnectionsStore } from '@features/connections/renderer';
import { useSettingsStore } from '@features/settings/renderer';
import {
  TABS_LIMITS,
  workspaceGetTabs,
  workspaceSetTabs,
  type PersistedTab,
  type WorkspaceTabs,
} from '@features/workspace/contracts';
import { queryEditorReadFile } from '../contracts';
import { openQueryTab } from './api';
import { createDocument, getText, onAnyContentChange } from './documents';
import { useEditorUiStore } from './editorUiStore';
import { fileName, type NewTabInput, type QueryTab } from './tabsModel';
import { useTabsStore } from './tabsStore';

const PERSIST_DEBOUNCE_MS = 500;

let persistTimer: ReturnType<typeof setTimeout> | undefined;
let persistEnabled = false;

/** Resolves when `ready()` is true (checked on every store change), or after `timeoutMs`. */
function when(subscribe: (fn: () => void) => () => void, ready: () => boolean, timeoutMs = 5000): Promise<void> {
  if (ready()) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, timeoutMs);
    const off = subscribe(() => {
      if (ready()) done();
    });
    function done() {
      clearTimeout(timer);
      off();
      resolve();
    }
  });
}

export function persistedSnapshot(
  tabs: readonly QueryTab[],
  activeTabId: string,
  options: { keepText: boolean; wordWrap: boolean; textOf: (id: string) => string },
): WorkspaceTabs {
  return {
    activeTabId,
    wordWrap: options.wordWrap,
    tabs: tabs.slice(0, TABS_LIMITS.maxTabs).map((t) => {
      const entry: PersistedTab = { id: t.id, title: t.title.slice(0, 200) || 'Query' };
      if (t.customTitle) entry.customTitle = true;
      if (t.filePath) entry.filePath = t.filePath;
      if (t.profileId) entry.profileId = t.profileId;
      if (t.database) entry.database = t.database;
      if (t.dirty) entry.dirty = true;
      if (options.keepText && (t.dirty || !t.filePath)) {
        const text = options.textOf(t.id);
        if (text && text.length <= TABS_LIMITS.maxTextLength) entry.text = text;
      }
      return entry;
    }),
  };
}

function snapshot(): WorkspaceTabs {
  const { tabs, activeTabId } = useTabsStore.getState();
  return persistedSnapshot(tabs, activeTabId, {
    keepText: useSettingsStore.getState().settings.restoreUnsavedText,
    wordWrap: useEditorUiStore.getState().wordWrap,
    textOf: getText,
  });
}

export function persistTabsSoon(): void {
  if (!persistEnabled) return;
  clearTimeout(persistTimer);
  persistTimer = setTimeout(persistTabsNow, PERSIST_DEBOUNCE_MS);
}

/** Writes the tabs now. Resolves once workspace.json has them (never rejects). */
export function persistTabsNow(): Promise<void> {
  if (!persistEnabled) return Promise.resolve();
  clearTimeout(persistTimer);
  return ipc.invoke(workspaceSetTabs, snapshot()).then(
    () => undefined,
    (err: unknown) => console.error('Failed to save tabs', err),
  );
}

async function restoreTab(t: PersistedTab): Promise<NewTabInput | null> {
  let text = t.text ?? '';
  let dirty = Boolean(t.dirty && t.text !== undefined);
  let filePath = t.filePath;
  if (filePath) {
    const file = await ipc.invoke(queryEditorReadFile, { path: filePath }).catch(() => null);
    if (file) {
      if (!dirty) text = file.text;
    } else if (t.text !== undefined) {
      filePath = undefined;
      dirty = true;
    } else {
      return null;
    }
  } else {
    dirty = Boolean(t.dirty && text);
  }
  createDocument(t.id, text, { dirty });
  return {
    id: t.id,
    title: filePath && !t.customTitle ? fileName(filePath) : t.title,
    customTitle: t.customTitle,
    filePath,
    profileId: t.profileId,
    database: t.database,
    dirty,
  };
}

/** Restores the persisted tabs (or opens one empty tab), then starts persisting changes. */
let restoring: Promise<void> | undefined;

/**
 * Restores the saved tabs once per renderer lifetime. Startup can run twice (React StrictMode re-runs
 * effects in development, and HMR remounts), and a second restore would add every saved tab again.
 */
export function restoreTabs(): Promise<void> {
  restoring ??= restoreTabsOnce();
  return restoring;
}

async function restoreTabsOnce(): Promise<void> {
  const saved = await ipc.invoke(workspaceGetTabs).catch(() => null);
  await when(useConnectionsStore.subscribe, () => useConnectionsStore.getState().loaded, 3000);
  const { profiles, loaded: profilesLoaded } = useConnectionsStore.getState();
  const profileIds = new Set(profiles.map((p) => p.id));

  const restored = saved ? await Promise.all(saved.tabs.map(restoreTab)) : [];
  const store = useTabsStore.getState();
  for (const tab of restored) {
    if (!tab) continue;
    const knownProfile = !tab.profileId || !profilesLoaded || profileIds.has(tab.profileId);
    store.addTab({ ...tab, ...(knownProfile ? {} : { profileId: undefined, database: undefined }) });
  }
  if (saved?.wordWrap) useEditorUiStore.getState().setWordWrap(true);
  const { tabs } = useTabsStore.getState();
  if (tabs.length === 0) openQueryTab();
  else if (saved && tabs.some((t) => t.id === saved.activeTabId)) store.setActiveTab(saved.activeTabId);
  useTabsStore.setState({ restored: true });

  // Never persist before settings load: the default (restoreUnsavedText off) would erase opted-in text.
  await when(useSettingsStore.subscribe, () => useSettingsStore.getState().loaded, 10_000);
  if (!useSettingsStore.getState().loaded) return;
  persistEnabled = true;
  useTabsStore.subscribe((s, prev) => {
    if (s.tabs !== prev.tabs || s.activeTabId !== prev.activeTabId) persistTabsSoon();
  });
  useEditorUiStore.subscribe((s, prev) => {
    if (s.wordWrap !== prev.wordWrap) persistTabsSoon();
  });
  useSettingsStore.subscribe((s, prev) => {
    // Turning the opt-in off erases persisted text right away.
    if (s.settings.restoreUnsavedText !== prev.settings.restoreUnsavedText) void persistTabsNow();
  });
  onAnyContentChange(() => {
    if (useSettingsStore.getState().settings.restoreUnsavedText) persistTabsSoon();
  });
  window.addEventListener('beforeunload', () => void persistTabsNow());
  persistTabsSoon();
}
