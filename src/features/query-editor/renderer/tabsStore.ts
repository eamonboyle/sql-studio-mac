/**
 * Query tab list (zustand). Holds metadata only; SQL text lives in Monaco models (documents.ts).
 * Reducers are in tabsModel.ts. Switching tabs never changes any tab's context.
 */
import { create } from 'zustand';
import {
  activeTab,
  addTab,
  duplicateTab,
  moveTab,
  removeTab,
  renameTab,
  setActive,
  setTabContext,
  updateTab,
  type NewTabInput,
  type QueryTab,
  type TabContext,
  type TabsSnapshot,
} from './tabsModel';

export type { QueryTab, TabContext } from './tabsModel';

interface TabsState extends TabsSnapshot {
  /** True once the persisted workspace tabs were restored (or there was nothing to restore). */
  restored: boolean;
  setActiveTab(id: string): void;
  addTab(input: NewTabInput): void;
  removeTab(id: string): void;
  moveTab(id: string, toIndex: number): void;
  renameTab(id: string, title: string): void;
  duplicateTab(id: string, newId: string): void;
  setContext(id: string, context: TabContext): void;
  updateTab(id: string, patch: Partial<Omit<QueryTab, 'id'>>): void;
  setDirty(id: string, dirty: boolean): void;
  replaceAll(snapshot: TabsSnapshot): void;
}

export function newTabId(): string {
  return `tab-${crypto.randomUUID().slice(0, 13)}`;
}

const snapshotOf = (s: TabsSnapshot): TabsSnapshot => ({ tabs: s.tabs, activeTabId: s.activeTabId });

export const useTabsStore = create<TabsState>((set) => {
  const apply = (fn: (s: TabsSnapshot) => TabsSnapshot) =>
    set((s) => {
      const next = fn(snapshotOf(s));
      return next.tabs === s.tabs && next.activeTabId === s.activeTabId ? s : next;
    });

  return {
    tabs: [],
    activeTabId: '',
    restored: false,
    setActiveTab: (id) => apply((s) => setActive(s, id)),
    addTab: (input) => apply((s) => addTab(s, input)),
    removeTab: (id) => apply((s) => removeTab(s, id)),
    moveTab: (id, toIndex) => apply((s) => moveTab(s, id, toIndex)),
    renameTab: (id, title) => apply((s) => renameTab(s, id, title)),
    duplicateTab: (id, newId) => apply((s) => duplicateTab(s, id, newId)),
    setContext: (id, context) => apply((s) => setTabContext(s, id, context)),
    updateTab: (id, patch) => apply((s) => updateTab(s, id, patch)),
    setDirty: (id, dirty) => apply((s) => updateTab(s, id, { dirty })),
    replaceAll: (snapshot) => set({ ...snapshot, restored: true }),
  };
});

export function useActiveTab(): QueryTab | undefined {
  return useTabsStore((s) => activeTab(s));
}

export function getActiveTab(): QueryTab | undefined {
  return activeTab(useTabsStore.getState());
}

export function getTab(id: string): QueryTab | undefined {
  return useTabsStore.getState().tabs.find((t) => t.id === id);
}
