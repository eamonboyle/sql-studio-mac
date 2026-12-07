/**
 * Explorer renderer state: loaded metadata per load key, expanded nodes, selection and the
 * per-database object filter. Metadata comes from main (which caches); the renderer keeps what it
 * has shown so re-expanding a node never re-requests it. Refresh drops both caches for the scope.
 */
import { create } from 'zustand';
import { ipc, IpcClientError } from '@shared/ipc/renderer/client';
import type { AppError } from '@shared/types';
import { useInspectorStore } from '@features/schema-inspector/renderer';
import { explorerChildren, explorerDatabases, explorerObjects, explorerRefresh, explorerSearch } from '../contracts';
import { loadKey, loadKeyInScope, scopeKey, type LoadRequest, type LoadState } from './tree';

export function toAppError(err: unknown): AppError {
  if (err instanceof IpcClientError) return err.error;
  return { code: 'internal', kind: 'internal', message: 'Something went wrong. See the application log for details.' };
}

function fetchRequest(r: LoadRequest): Promise<unknown> {
  switch (r.type) {
    case 'databases':
      return ipc.invoke(explorerDatabases, { profileId: r.profileId });
    case 'objects':
      return ipc.invoke(explorerObjects, { profileId: r.profileId, database: r.database, kind: r.kind });
    case 'children':
      return ipc.invoke(explorerChildren, {
        profileId: r.profileId,
        database: r.database,
        objectId: r.objectId,
        kind: r.kind,
      });
    case 'search':
      return ipc.invoke(explorerSearch, { profileId: r.profileId, database: r.database, text: r.text, limit: 200 });
  }
}

export interface FilterScope {
  profileId: string;
  database: string;
}

interface ExplorerState {
  loads: Record<string, LoadState | undefined>;
  expanded: Record<string, boolean | undefined>;
  selectedId?: string;
  /** Database the filter box applies to (follows the selection). */
  filterScope?: FilterScope;
  /** Raw input text per scope key. */
  filterInput: Record<string, string | undefined>;
  /** Debounced text that drives explorer:search, per scope key. */
  filters: Record<string, string | undefined>;

  load(request: LoadRequest, options?: { force?: boolean }): Promise<void>;
  setExpanded(id: string, expanded: boolean): void;
  select(id: string | undefined, scope?: FilterScope): void;
  setFilterInput(scope: FilterScope, text: string): void;
  applyFilter(scope: FilterScope, text: string): void;
  clearFilter(scope: FilterScope): void;
  /** Invalidates main + renderer caches for the profile or one database; expanded nodes and the inspector reload. */
  refresh(profileId: string, database?: string): Promise<void>;
  /** Drops everything for a profile (disconnect). Expanded state is kept. */
  forgetProfile(profileId: string): void;
  /** Transient message for action results/failures (shown under the tree). */
  notice?: { id: number; message: string; tone: 'info' | 'error' };
  /** Last completed refresh (main caches already cleared), for features holding their own metadata caches. */
  lastRefresh?: { seq: number; profileId: string; database?: string };
  notify(message: string, tone?: 'info' | 'error'): void;
  dismissNotice(): void;
}

export const useExplorerStore = create<ExplorerState>((set, get) => ({
  loads: {},
  expanded: {},
  filterInput: {},
  filters: {},

  async load(request, options = {}) {
    const key = loadKey(request);
    const current = get().loads[key];
    if (current && !options.force && current.status !== 'error') return;
    if (current?.status === 'loading') return;
    const loading: LoadState = { status: 'loading', data: current?.data };
    set((s) => ({ loads: { ...s.loads, [key]: loading } }));
    // Only the request that owns the slot may fill it: dropped (refresh/disconnect) while loading, or
    // superseded by a newer request after a refresh, its result is stale.
    const owns = () => get().loads[key] === loading;
    try {
      const data = await fetchRequest(request);
      if (owns()) set((s) => ({ loads: { ...s.loads, [key]: { status: 'loaded', data } } }));
    } catch (err) {
      if (owns()) set((s) => ({ loads: { ...s.loads, [key]: { status: 'error', error: toAppError(err) } } }));
    }
  },

  setExpanded(id, expanded) {
    set((s) => ({ expanded: { ...s.expanded, [id]: expanded } }));
  },

  select(id, scope) {
    set((s) => ({ selectedId: id, filterScope: scope ?? s.filterScope }));
  },

  setFilterInput(scope, text) {
    const key = scopeKey(scope.profileId, scope.database);
    set((s) => ({ filterInput: { ...s.filterInput, [key]: text } }));
  },

  applyFilter(scope, text) {
    const key = scopeKey(scope.profileId, scope.database);
    set((s) => ({ filters: { ...s.filters, [key]: text.trim() || undefined } }));
  },

  clearFilter(scope) {
    const key = scopeKey(scope.profileId, scope.database);
    set((s) => ({
      filterInput: { ...s.filterInput, [key]: undefined },
      filters: { ...s.filters, [key]: undefined },
    }));
  },

  async refresh(profileId, database) {
    set((s) => ({
      loads: Object.fromEntries(Object.entries(s.loads).filter(([k]) => !loadKeyInScope(k, profileId, database))),
    }));
    await ipc
      .invoke(explorerRefresh, database === undefined ? { profileId } : { profileId, database })
      .catch(() => undefined);
    // Re-render requests the expanded nodes again (they're "missing" now).
    set((s) => ({
      loads: { ...s.loads },
      lastRefresh: { seq: (s.lastRefresh?.seq ?? 0) + 1, profileId, ...(database === undefined ? {} : { database }) },
    }));
    const inspector = useInspectorStore.getState();
    const target = inspector.target;
    if (target?.profileId === profileId && (database === undefined || target.database === database)) inspector.reload();
  },

  notify(message, tone = 'info') {
    set((s) => ({ notice: { id: (s.notice?.id ?? 0) + 1, message, tone } }));
  },

  dismissNotice() {
    set({ notice: undefined });
  },

  forgetProfile(profileId) {
    set((s) => ({
      loads: Object.fromEntries(Object.entries(s.loads).filter(([k]) => !loadKeyInScope(k, profileId))),
      selectedId: s.selectedId?.startsWith(`${encodeURIComponent(profileId)}/`) ? undefined : s.selectedId,
    }));
  },
}));
