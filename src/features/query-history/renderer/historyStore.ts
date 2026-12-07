import { create } from 'zustand';
import { ipc } from '@shared/ipc/renderer/client';
import {
  historyChanged,
  historyClear,
  historyDelete,
  historyList,
  type HistoryEntry,
  type HistoryFacets,
  type HistoryStatus,
} from '../contracts';

export const PAGE_SIZE = 200;
export type SidebarView = 'explorer' | 'history';

interface Filters {
  query: string;
  profileId: string;
  database: string;
  status: HistoryStatus | '';
}

interface HistoryState extends Filters {
  view: SidebarView;
  entries: HistoryEntry[];
  total: number;
  facets: HistoryFacets;
  loaded: boolean;
  selectedId?: string;
  /** Incremented to ask the panel to focus its search box. */
  focusSearch: number;
  setView(view: SidebarView): void;
  setFilters(patch: Partial<Filters>): void;
  select(id: string | undefined): void;
  refresh(): Promise<void>;
  loadMore(): Promise<void>;
  remove(id: string): Promise<void>;
  clearAll(): Promise<void>;
}

let requestSeq = 0;

function toInput(f: Filters, offset: number) {
  return {
    limit: PAGE_SIZE,
    offset,
    ...(f.query.trim() ? { query: f.query.trim() } : {}),
    ...(f.profileId ? { profileId: f.profileId } : {}),
    ...(f.database ? { database: f.database } : {}),
    ...(f.status ? { status: f.status } : {}),
  };
}

export const useHistoryStore = create<HistoryState>((set, get) => ({
  view: 'explorer',
  query: '',
  profileId: '',
  database: '',
  status: '',
  entries: [],
  total: 0,
  facets: { profiles: [], databases: [] },
  loaded: false,
  focusSearch: 0,
  setView(view) {
    set({ view });
    if (view === 'history') void get().refresh();
  },
  setFilters(patch) {
    set(patch);
    void get().refresh();
  },
  select(id) {
    set({ selectedId: id });
  },
  async refresh() {
    const seq = ++requestSeq;
    const result = await ipc.invoke(historyList, toInput(get(), 0));
    if (seq !== requestSeq) return;
    const { selectedId } = get();
    set({
      entries: result.entries,
      total: result.total,
      facets: result.facets,
      loaded: true,
      selectedId: selectedId && result.entries.some((e) => e.id === selectedId) ? selectedId : undefined,
    });
  },
  async loadMore() {
    const { entries, total } = get();
    if (entries.length >= total) return;
    const seq = requestSeq;
    const result = await ipc.invoke(historyList, toInput(get(), entries.length));
    if (seq !== requestSeq) return;
    const known = new Set(get().entries.map((e) => e.id));
    set({ entries: [...get().entries, ...result.entries.filter((e) => !known.has(e.id))], total: result.total });
  },
  async remove(id) {
    await ipc.invoke(historyDelete, { id });
    await get().refresh();
  },
  async clearAll() {
    await ipc.invoke(historyClear);
    await get().refresh();
  },
}));

/** Refreshes the visible list when main reports a change. Returns an unsubscribe function. */
export function subscribeHistoryChanges(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const off = ipc.on(historyChanged, () => {
    if (useHistoryStore.getState().view !== 'history' || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void useHistoryStore.getState().refresh();
    }, 150);
  });
  return () => {
    off();
    if (timer) clearTimeout(timer);
  };
}
