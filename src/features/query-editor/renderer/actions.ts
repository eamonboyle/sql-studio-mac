/**
 * Query-editor user actions: tab lifecycle, files, running and context changes. UI components and
 * command handlers call these; they own every confirmation (unsaved changes, open transaction,
 * production) so no path can skip one.
 */
import { ipc, IpcClientError } from '@shared/ipc/renderer/client';
import { isProduction } from '@shared/environment';
import { useConnectionsStore } from '@features/connections/renderer';
import { useSettingsStore } from '@features/settings/renderer';
import { queryEditorOpenFile, queryEditorSaveFile, queryEditorSaveFileAs } from '../contracts';
import { openQueryTab } from './api';
import { prefetchCompletion } from './completionProvider';
import {
  createDocument,
  disposeDocument,
  executionTarget,
  getEditor,
  getText,
  markSaved,
  markUnsaved,
} from './documents';
import { useEditorUiStore } from './editorUiStore';
import {
  cancelExecution,
  changeSessionContext,
  closeSession,
  isBusyStatus,
  runExecution,
  sessionTransactionCount,
  tabStatus,
} from './execution';
import { ask, sqlPreview, usePromptStore } from './prompts';
import { fileName, neighbourTab, nextUntitledTitle, tabsToClose } from './tabsModel';
import { getActiveTab, getTab, newTabId, useTabsStore } from './tabsStore';

function errorMessage(err: unknown): string {
  if (err instanceof IpcClientError) return err.error.message;
  return err instanceof Error ? err.message : 'Something went wrong.';
}

export function notify(message: string, kind: 'error' | 'info' = 'error'): void {
  useEditorUiStore.getState().setNotice({ message, kind });
}

export function focusEditor(): void {
  requestAnimationFrame(() => getEditor()?.focus());
}

// ---- tabs -----------------------------------------------------------------------------------

export function newTab(): void {
  openQueryTab();
  focusEditor();
}

export function activateTab(id: string): void {
  useTabsStore.getState().setActiveTab(id);
}

export function cycleTab(delta: 1 | -1): void {
  const id = neighbourTab(useTabsStore.getState(), delta);
  if (id) {
    activateTab(id);
    focusEditor();
  }
}

export function duplicateTab(id: string): void {
  const source = getTab(id);
  if (!source) return;
  const copyId = newTabId();
  const text = getText(id);
  createDocument(copyId, text, { dirty: text.length > 0 });
  const store = useTabsStore.getState();
  store.duplicateTab(id, copyId);
  // The copy exists only in memory: closing it asks to save unless it is empty.
  store.setDirty(copyId, text.length > 0);
  focusEditor();
}

export function renameTab(id: string, title: string): void {
  useTabsStore.getState().renameTab(id, title);
}

const closing = new Map<string, Promise<boolean>>();

/**
 * Closes a tab after the unsaved-changes prompt, cancelling a running query and closing its
 * session (with the open-transaction warning). Resolves false when the user cancelled.
 * A second request for a tab that is already closing joins the first instead of closing it twice.
 */
export function closeTab(id: string): Promise<boolean> {
  const pending = closing.get(id);
  if (pending) return pending;
  const close = closeTabOnce(id).finally(() => closing.delete(id));
  closing.set(id, close);
  return close;
}

async function closeTabOnce(id: string): Promise<boolean> {
  const tab = getTab(id);
  if (!tab) return true;
  if (tab.dirty) {
    activateTab(id);
    const choice = await ask({ kind: 'unsaved', tabTitle: tab.title });
    if (choice === 'cancel') return false;
    if (choice === 'save' && !(await saveTab(id))) return false;
  }
  if (isBusyStatus(tabStatus(id))) await cancelExecution(id);
  if (!(await closeSessionWithWarning(id, tab.title, 'close'))) return false;
  useTabsStore.getState().removeTab(id);
  disposeDocument(id);
  focusEditor();
  return true;
}

/** Closes several tabs in order, stopping at the first one the user keeps. */
export async function closeTabs(ids: readonly string[]): Promise<void> {
  for (const id of ids) if (!(await closeTab(id))) return;
}

export function closeOtherTabs(id: string): Promise<void> {
  return closeTabs(tabsToClose(useTabsStore.getState(), id, 'others'));
}

export function closeTabsToTheRight(id: string): Promise<void> {
  return closeTabs(tabsToClose(useTabsStore.getState(), id, 'right'));
}

let closeActiveQueue: Promise<void> = Promise.resolve();
let closeActiveEpoch = 0;

/**
 * File ▸ Close Tab (Cmd+W). Each press closes one tab, even when presses (key repeat) arrive while
 * the previous close is still closing its session: presses queue and each targets the tab that is
 * active when its turn comes. A press while a prompt is open is ignored (the prompt is modal), and
 * a cancelled close drops the presses queued behind it.
 */
export function closeActiveTab(): Promise<void> {
  if (usePromptStore.getState().current) return Promise.resolve();
  const epoch = closeActiveEpoch;
  const run = closeActiveQueue.then(async () => {
    if (epoch !== closeActiveEpoch) return;
    const tab = getActiveTab();
    if (tab && !(await closeTab(tab.id))) closeActiveEpoch++;
  });
  closeActiveQueue = run.catch(() => {
    closeActiveEpoch++;
  });
  return run;
}

/** Closes the tab's query session; asks before rolling back an open transaction. */
async function closeSessionWithWarning(
  id: string,
  title: string,
  reason: 'close' | 'changeConnection',
): Promise<boolean> {
  try {
    const result = await closeSession(id, false);
    if (result.closed || result.openTransactionCount === 0) return true;
    const ok = await ask({ kind: 'openTransaction', tabTitle: title, count: result.openTransactionCount, reason });
    if (!ok) return false;
    await closeSession(id, true);
    return true;
  } catch (err) {
    notify(`Couldn't close the query session: ${errorMessage(err)}`);
    return false;
  }
}

// ---- files ----------------------------------------------------------------------------------

function isBlankUntitled(id: string): boolean {
  const tab = getTab(id);
  return Boolean(tab && !tab.filePath && !tab.dirty && getText(id).trim() === '');
}

let opening: Promise<void> | undefined;

/** One Open dialog at a time: a second press while one is showing does nothing. */
export function openFile(): Promise<void> {
  opening ??= openFileNow().finally(() => {
    opening = undefined;
  });
  return opening;
}

async function openFileNow(): Promise<void> {
  let file;
  try {
    file = await ipc.invoke(queryEditorOpenFile);
  } catch (err) {
    notify(`Couldn't open the file: ${errorMessage(err)}`);
    return;
  }
  if (!file) return;
  const store = useTabsStore.getState();
  const existing = store.tabs.find((t) => t.filePath === file.path);
  if (existing) {
    activateTab(existing.id);
    focusEditor();
    return;
  }
  const active = getActiveTab();
  if (active && isBlankUntitled(active.id)) {
    // Reuse an untouched empty tab, keeping its connection context.
    createDocument(active.id, file.text);
    store.updateTab(active.id, { filePath: file.path, title: file.name, customTitle: undefined, dirty: false });
  } else {
    const id = newTabId();
    createDocument(id, file.text);
    store.addTab({ id, filePath: file.path, profileId: active?.profileId, database: active?.database });
  }
  focusEditor();
}

const saveQueues = new Map<string, Promise<boolean>>();

/**
 * Saves to the tab's file (or asks for one). Resolves false when cancelled or failed.
 * Saves of one tab run one after another: a second Cmd+S pressed before the first save's dialog
 * appeared then writes to the file just chosen instead of opening a second dialog. Saves queued
 * behind one that was cancelled or failed are dropped.
 */
export function saveTab(id: string, options: { as?: boolean } = {}): Promise<boolean> {
  const previous = saveQueues.get(id);
  const next = previous ? previous.then((ok) => (ok ? saveTabNow(id, options) : false)) : saveTabNow(id, options);
  saveQueues.set(id, next);
  const done = () => {
    if (saveQueues.get(id) === next) saveQueues.delete(id);
  };
  next.then(done, done);
  return next;
}

async function saveTabNow(id: string, options: { as?: boolean }): Promise<boolean> {
  const tab = getTab(id);
  if (!tab) return false;
  const text = getText(id);
  try {
    let saved = null;
    if (tab.filePath && !options.as) {
      try {
        saved = await ipc.invoke(queryEditorSaveFile, { path: tab.filePath, text });
      } catch (err) {
        if (!(err instanceof IpcClientError && err.error.code === 'file_not_allowed')) throw err;
      }
    }
    saved ??= await ipc.invoke(queryEditorSaveFileAs, { text, suggestedName: tab.title });
    if (!saved) return false;
    // Only mark clean if nothing was typed while the write was in flight.
    if (getText(id) === text) markSaved(id);
    const store = useTabsStore.getState();
    store.updateTab(id, {
      filePath: saved.path,
      ...(tab.customTitle && tab.filePath === saved.path
        ? {}
        : { title: fileName(saved.path), customTitle: undefined }),
    });
    // Save as replaced a file another tab has open: that tab's text no longer matches the file, so it
    // becomes untitled unsaved text rather than a clean tab silently claiming (and later overwriting) it.
    for (const other of store.tabs) {
      if (other.id === id || other.filePath !== saved.path) continue;
      useTabsStore.getState().updateTab(other.id, {
        filePath: undefined,
        title: nextUntitledTitle(useTabsStore.getState().tabs),
        customTitle: undefined,
      });
      markUnsaved(other.id);
    }
    return true;
  } catch (err) {
    notify(`Couldn't save the file: ${errorMessage(err)}`);
    return false;
  }
}

export async function saveActiveTab(options: { as?: boolean } = {}): Promise<void> {
  const tab = getActiveTab();
  if (tab) await saveTab(tab.id, options);
}

// ---- connection context ---------------------------------------------------------------------

/**
 * Connects a profile if needed. Opens the password prompt when required and waits for it.
 * Never connects anything the user didn't ask for (only called from Run / connection picker).
 */
export async function ensureConnected(profileId: string): Promise<boolean> {
  const connections = useConnectionsStore.getState();
  if (connections.statuses[profileId]?.state === 'connected') return true;
  const status = await connections.connect(profileId);
  if (status?.state === 'connected') return true;
  if (status?.state === 'error') {
    notify(status.error?.message ?? "Couldn't connect.");
    return false;
  }
  if (status === undefined && useConnectionsStore.getState().passwordPrompt) {
    await new Promise<void>((resolve) => {
      const off = useConnectionsStore.subscribe((s) => {
        if (!s.passwordPrompt) {
          off();
          resolve();
        }
      });
    });
  }
  return useConnectionsStore.getState().statuses[profileId]?.state === 'connected';
}

/**
 * Applies a context change to the tab's session, asking before an open transaction is rolled
 * back. Resolves false when cancelled or failed (the tab keeps its old context).
 */
async function applySessionContext(id: string, profileId: string, database: string | undefined): Promise<boolean> {
  const tab = getTab(id);
  let result = await changeSessionContext(id, profileId, database);
  if (!result.ok && result.code === 'open_transaction') {
    const known = sessionTransactionCount(id);
    const count = known === null ? null : Math.max(1, known);
    const ok = await ask({
      kind: 'openTransaction',
      tabTitle: tab?.title ?? 'This tab',
      count,
      reason: 'changeConnection',
    });
    if (!ok) return false;
    result = await changeSessionContext(id, profileId, database, true);
  }
  if (!result.ok) {
    notify(result.message);
    return false;
  }
  return true;
}

/** Points ONE tab at another connection (connecting it if needed). Never touches other tabs. */
export async function changeTabConnection(id: string, profileId: string): Promise<void> {
  const tab = getTab(id);
  if (!tab || tab.profileId === profileId) return;
  if (isBusyStatus(tabStatus(id))) {
    notify('Stop the running query before changing the connection.', 'info');
    return;
  }
  if (!(await ensureConnected(profileId))) return;
  const profile = useConnectionsStore.getState().profiles.find((p) => p.id === profileId);
  const database = profile?.defaultDatabase;
  if (!(await applySessionContext(id, profileId, database))) return;
  useTabsStore.getState().setContext(id, { profileId, database });
  prefetchCompletion(profileId, database);
}

/** Changes ONE tab's database (USE on its session when it has an open one). */
export async function changeTabDatabase(id: string, database: string): Promise<void> {
  const tab = getTab(id);
  if (!tab?.profileId || tab.database === database) return;
  if (isBusyStatus(tabStatus(id))) {
    notify('Stop the running query before changing the database.', 'info');
    return;
  }
  if (!(await applySessionContext(id, tab.profileId, database))) return;
  useTabsStore.getState().setContext(id, { profileId: tab.profileId, database });
  prefetchCompletion(tab.profileId, database);
}

// ---- execution ------------------------------------------------------------------------------

async function confirmProduction(id: string, sql: string): Promise<boolean> {
  const tab = getTab(id);
  const profile = useConnectionsStore.getState().profiles.find((p) => p.id === tab?.profileId);
  if (!tab || !profile || !isProduction(profile.environment)) return true;
  if (!useSettingsStore.getState().settings.confirmProductionExecution) return true;
  return ask({
    kind: 'production',
    connectionName: profile.name,
    server: tab.server ?? profile.server,
    database: tab.database ?? profile.defaultDatabase,
    environment: profile.environment,
    environmentColor: profile.environmentColor,
    ...sqlPreview(sql),
  });
}

/** Runs the selection (or the whole editor) of a tab. */
export async function runTab(id: string): Promise<void> {
  const tab = getTab(id);
  if (!tab) return;
  if (isBusyStatus(tabStatus(id))) return;
  const target = executionTarget(id);
  if (!target.sql.trim()) {
    notify('There is no SQL to run.', 'info');
    return;
  }
  if (!tab.profileId) {
    // No context: let the user choose one explicitly rather than guessing.
    useEditorUiStore.getState().setConnectionMenuOpen(true);
    return;
  }
  const profileId = tab.profileId;
  if (!(await ensureConnected(profileId))) return;
  if (!(await confirmProduction(id, target.sql))) return;
  const current = getTab(id);
  // The context must not have changed while a prompt was open.
  if (!current || current.profileId !== profileId) return;
  try {
    await runExecution({
      tabId: id,
      profileId,
      database: current.database,
      sql: target.sql,
      selection: { startLine: target.startLine, startColumn: target.startColumn },
    });
  } catch (err) {
    notify(errorMessage(err));
  }
}

export async function runActiveTab(): Promise<void> {
  const tab = getActiveTab();
  if (tab) await runTab(tab.id);
}

export async function cancelActiveTab(): Promise<void> {
  const tab = getActiveTab();
  if (tab && isBusyStatus(tabStatus(tab.id))) await cancelExecution(tab.id);
}
