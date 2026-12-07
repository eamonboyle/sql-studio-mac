/**
 * query-results UI state (zustand). Per query tab: which result view is shown and, per result
 * set, column widths and local sort. Everything resets when the tab's executionId changes, so
 * memory never grows with repeated executions. Also holds the results-toolbar item registry.
 *
 * Row data is NOT stored here — it lives in query-execution's store (append-only arrays).
 */
import type { ReactNode } from 'react';
import { create } from 'zustand';
import type { ResultSetState, TabExecution } from '@features/query-execution/renderer';
import type { CopyMode } from './grid/ResultsGrid';
import type { SortState } from './model/sort';
import type { ResultsView } from './model/view';

export interface GridUiState {
  /** Column id (column index as a string) → width in px. User-resized widths only. */
  columnSizing: Record<string, number>;
  sort: SortState | null;
}

export interface TabResultsUi {
  executionId: string;
  /** null = automatic (first result set, or Messages when there is none). */
  view: ResultsView | null;
  grids: Record<number, GridUiState | undefined>;
}

/** Context handed to toolbar items (e.g. the exports agent's Export menu). */
export interface ResultsToolbarContext {
  tabId: string;
  execution: TabExecution;
  /** Result set currently shown, or null on the Messages view. */
  resultSet: ResultSetState | null;
  running: boolean;
  /** Copies from the visible grid like its Copy menu (no-op on the Messages view). */
  copy(mode: CopyMode): Promise<void>;
}

export interface ResultsToolbarItem {
  id: string;
  /** Lower first. The built-in Copy menu is order 100. */
  order?: number;
  render: (ctx: ResultsToolbarContext) => ReactNode;
}

interface ResultsState {
  tabs: Record<string, TabResultsUi | undefined>;
  toolbarItems: ResultsToolbarItem[];
  setView(tabId: string, executionId: string, view: ResultsView): void;
  setGridUi(tabId: string, executionId: string, resultIndex: number, patch: Partial<GridUiState>): void;
  forgetTab(tabId: string): void;
  registerToolbarItem(item: ResultsToolbarItem): () => void;
}

export const EMPTY_GRID_UI: GridUiState = Object.freeze({ columnSizing: {}, sort: null }) as GridUiState;

function tabFor(state: ResultsState, tabId: string, executionId: string): TabResultsUi {
  const current = state.tabs[tabId];
  return current && current.executionId === executionId ? current : { executionId, view: null, grids: {} };
}

export const useResultsStore = create<ResultsState>((set) => ({
  tabs: {},
  toolbarItems: [],
  setView(tabId, executionId, view) {
    set((s) => ({ tabs: { ...s.tabs, [tabId]: { ...tabFor(s, tabId, executionId), view } } }));
  },
  setGridUi(tabId, executionId, resultIndex, patch) {
    set((s) => {
      const tab = tabFor(s, tabId, executionId);
      const grid = { ...(tab.grids[resultIndex] ?? EMPTY_GRID_UI), ...patch };
      return { tabs: { ...s.tabs, [tabId]: { ...tab, grids: { ...tab.grids, [resultIndex]: grid } } } };
    });
  },
  forgetTab(tabId) {
    set((s) => {
      if (!s.tabs[tabId]) return s;
      const tabs = { ...s.tabs };
      delete tabs[tabId];
      return { tabs };
    });
  },
  registerToolbarItem(item) {
    set((s) => ({
      toolbarItems: [...s.toolbarItems.filter((i) => i.id !== item.id), item].sort(
        (a, b) => (a.order ?? 50) - (b.order ?? 50),
      ),
    }));
    return () => set((s) => ({ toolbarItems: s.toolbarItems.filter((i) => i !== item) }));
  },
}));

/** Adds an item to the results header toolbar (left of Copy). Returns an unregister function. */
export function registerResultsToolbarItem(item: ResultsToolbarItem): () => void {
  return useResultsStore.getState().registerToolbarItem(item);
}

type GridCopier = (mode: CopyMode) => Promise<void>;
const gridCopiers = new Map<string, GridCopier>();

/** The results view registers how to copy from its grid; toolbar items call copyFromGrid. */
export function setGridCopier(tabId: string, copier: GridCopier): () => void {
  gridCopiers.set(tabId, copier);
  return () => {
    if (gridCopiers.get(tabId) === copier) gridCopiers.delete(tabId);
  };
}

export function copyFromGrid(tabId: string, mode: CopyMode): Promise<void> {
  return gridCopiers.get(tabId)?.(mode) ?? Promise.resolve();
}

/** UI state for a tab, ignoring state left over from a previous execution. */
export function selectTabUi(tabId: string | undefined, executionId: string | undefined) {
  return (s: ResultsState): TabResultsUi | undefined => {
    if (!tabId || !executionId) return undefined;
    const tab = s.tabs[tabId];
    return tab && tab.executionId === executionId ? tab : undefined;
  };
}
