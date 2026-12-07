/**
 * Pure tab-list reducers (no React, zustand or Monaco) so tab behaviour is unit-testable.
 * Every reducer returns a new TabsSnapshot and never touches another tab's context.
 */
import type { EnvironmentKind } from '@shared/environment';

export interface TabContext {
  profileId?: string;
  database?: string;
}

export interface QueryTab extends TabContext {
  id: string;
  title: string;
  /** True once the user renamed the tab; otherwise file-backed tabs show the file name. */
  customTitle?: boolean;
  /** Text differs from the last saved/opened (or generated) baseline. */
  dirty: boolean;
  /** Absolute path of the .sql file backing this tab (chosen through a main-process dialog). */
  filePath?: string;
  /** Denormalised from the connection profile for chrome (rail, chips, status bar). */
  connectionName?: string;
  server?: string;
  environment?: EnvironmentKind;
  environmentColor?: string;
}

export interface TabsSnapshot {
  tabs: QueryTab[];
  activeTabId: string;
}

export interface NewTabInput extends TabContext {
  id: string;
  title?: string;
  filePath?: string;
  dirty?: boolean;
  customTitle?: boolean;
}

const UNTITLED = /^Query (\d+)$/;

/** "Query N" with N one above the highest untitled number in use. */
export function nextUntitledTitle(tabs: readonly QueryTab[]): string {
  const max = tabs.reduce((n, t) => {
    const m = UNTITLED.exec(t.title);
    return m ? Math.max(n, Number(m[1])) : n;
  }, 0);
  return `Query ${max + 1}`;
}

export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

export function activeTab(state: TabsSnapshot): QueryTab | undefined {
  return state.tabs.find((t) => t.id === state.activeTabId);
}

/** Inserts a tab after the active one (or at the end) and activates it. */
export function addTab(state: TabsSnapshot, input: NewTabInput): TabsSnapshot {
  // Ids key the tab strip, editor models and query sessions: a duplicate would leave ghost tabs.
  if (state.tabs.some((t) => t.id === input.id)) return state;
  const tab: QueryTab = {
    id: input.id,
    title: input.title ?? (input.filePath ? fileName(input.filePath) : nextUntitledTitle(state.tabs)),
    dirty: input.dirty ?? false,
    ...(input.customTitle ? { customTitle: true } : {}),
    ...(input.filePath ? { filePath: input.filePath } : {}),
    ...(input.profileId ? { profileId: input.profileId } : {}),
    ...(input.database ? { database: input.database } : {}),
  };
  const index = state.tabs.findIndex((t) => t.id === state.activeTabId);
  const tabs =
    index === -1 ? [...state.tabs, tab] : [...state.tabs.slice(0, index + 1), tab, ...state.tabs.slice(index + 1)];
  return { tabs, activeTabId: tab.id };
}

/**
 * Removes a tab. When it was active, activates its right neighbour (else the left one).
 * Returns the same snapshot when the id is unknown.
 */
export function removeTab(state: TabsSnapshot, id: string): TabsSnapshot {
  const index = state.tabs.findIndex((t) => t.id === id);
  if (index === -1) return state;
  const tabs = state.tabs.filter((t) => t.id !== id);
  if (state.activeTabId !== id) return { tabs, activeTabId: state.activeTabId };
  const next = tabs[index] ?? tabs[index - 1];
  return { tabs, activeTabId: next?.id ?? '' };
}

export function setActive(state: TabsSnapshot, id: string): TabsSnapshot {
  return state.tabs.some((t) => t.id === id) ? { ...state, activeTabId: id } : state;
}

/** Moves tab `id` to `toIndex` (index in the list after removal is clamped). */
export function moveTab(state: TabsSnapshot, id: string, toIndex: number): TabsSnapshot {
  const from = state.tabs.findIndex((t) => t.id === id);
  if (from === -1) return state;
  const tabs = [...state.tabs];
  const [tab] = tabs.splice(from, 1);
  const to = Math.max(0, Math.min(tabs.length, toIndex));
  if (to === from) return state;
  tabs.splice(to, 0, tab!);
  return { ...state, tabs };
}

export function renameTab(state: TabsSnapshot, id: string, title: string): TabsSnapshot {
  const trimmed = title.trim();
  if (!trimmed) return state;
  return updateTab(state, id, { title: trimmed.slice(0, 200), customTitle: true });
}

/** Copy of a tab (context + title "<title> copy"), inserted after it and activated. Never file-backed. */
export function duplicateTab(state: TabsSnapshot, id: string, newId: string): TabsSnapshot {
  const source = state.tabs.find((t) => t.id === id);
  if (!source) return state;
  const index = state.tabs.indexOf(source);
  const baseTitle = source.title.replace(/\.sql$/i, '');
  const { filePath: _file, ...rest } = source;
  const copy: QueryTab = { ...rest, id: newId, title: `${baseTitle} copy`, customTitle: true, dirty: false };
  const tabs = [...state.tabs.slice(0, index + 1), copy, ...state.tabs.slice(index + 1)];
  return { tabs, activeTabId: newId };
}

/** Sets ONE tab's connection context. No other tab is touched. */
export function setTabContext(state: TabsSnapshot, id: string, context: TabContext): TabsSnapshot {
  const tab = state.tabs.find((t) => t.id === id);
  if (!tab) return state;
  const next: Partial<QueryTab> = { profileId: context.profileId, database: context.database };
  if (context.profileId !== tab.profileId) {
    next.connectionName = undefined;
    next.server = undefined;
    next.environment = undefined;
    next.environmentColor = undefined;
  }
  return updateTab(state, id, next);
}

export function updateTab(state: TabsSnapshot, id: string, patch: Partial<Omit<QueryTab, 'id'>>): TabsSnapshot {
  const index = state.tabs.findIndex((t) => t.id === id);
  if (index === -1) return state;
  const current = state.tabs[index]!;
  const merged: QueryTab = { ...current, ...patch };
  for (const key of Object.keys(merged) as (keyof QueryTab)[]) if (merged[key] === undefined) delete merged[key];
  if (shallowEqual(merged, current)) return state;
  const tabs = [...state.tabs];
  tabs[index] = merged;
  return { ...state, tabs };
}

function shallowEqual(a: object, b: object): boolean {
  const ka = Object.keys(a);
  return (
    ka.length === Object.keys(b).length &&
    ka.every((k) => (a as Record<string, unknown>)[k] === (b as Record<string, unknown>)[k])
  );
}

/** Ids of the tabs "Close others" / "Close to the right" would close, in strip order. */
export function tabsToClose(state: TabsSnapshot, id: string, scope: 'others' | 'right'): string[] {
  const index = state.tabs.findIndex((t) => t.id === id);
  if (index === -1) return [];
  return scope === 'others'
    ? state.tabs.filter((t) => t.id !== id).map((t) => t.id)
    : state.tabs.slice(index + 1).map((t) => t.id);
}

/** Neighbour for Cmd+Shift+] / [ (wraps around). */
export function neighbourTab(state: TabsSnapshot, delta: 1 | -1): string | undefined {
  if (state.tabs.length === 0) return undefined;
  const index = state.tabs.findIndex((t) => t.id === state.activeTabId);
  const next = (index + delta + state.tabs.length) % state.tabs.length;
  return state.tabs[next]?.id;
}
