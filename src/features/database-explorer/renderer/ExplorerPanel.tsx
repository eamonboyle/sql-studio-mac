import { useEffect, useState } from 'react';
import { CircleAlert, Info, Plus, Server, X } from 'lucide-react';
import { Button, EmptyState, Tooltip } from '@shared/ui';
import { ConnectionList, useConnectionsStore } from '@features/connections/renderer';
import { useInspectorStore } from '@features/schema-inspector/renderer';
import { runCommand } from '@app/renderer/commands';
import { ExplorerScrollContext } from './context';
import { bridgeConnectionKeys, DatabaseTree } from './DatabaseTree';
import { useExplorerStore } from './explorerStore';
import { FilterBar } from './FilterBar';

const renderTree = (profileId: string) => <DatabaseTree profileId={profileId} />;

/**
 * Drops renderer metadata (and closes the inspector) for profiles that are no longer connected; keeps
 * selections exclusive.
 */
function useConnectionSync() {
  useEffect(() => {
    const sync = (statuses: ReturnType<typeof useConnectionsStore.getState>['statuses']) => {
      const explorer = useExplorerStore.getState();
      const connected = new Set(
        Object.values(statuses)
          .filter((s) => s.state === 'connected')
          .map((s) => s.profileId),
      );
      const known = new Set(Object.keys(explorer.loads).map((k) => k.split('\u001f')[0]!));
      for (const id of known) if (!connected.has(id)) explorer.forgetProfile(id);
      const scope = explorer.filterScope;
      if (scope && !connected.has(scope.profileId)) useExplorerStore.setState({ filterScope: undefined });
      const inspector = useInspectorStore.getState();
      if (inspector.target && !connected.has(inspector.target.profileId)) inspector.close();
    };
    sync(useConnectionsStore.getState().statuses);
    return useConnectionsStore.subscribe((s, prev) => {
      if (s.statuses !== prev.statuses) sync(s.statuses);
      // Selecting a connection row clears the tree selection (one highlight at a time).
      if (s.selectedId && s.selectedId !== prev.selectedId) useExplorerStore.getState().select(undefined);
    });
  }, []);
}

function NoticeBar() {
  const notice = useExplorerStore((s) => s.notice);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => useExplorerStore.getState().dismissNotice(), 8000);
    return () => clearTimeout(timer);
  }, [notice]);
  if (!notice) return null;
  const Icon = notice.tone === 'error' ? CircleAlert : Info;
  return (
    <div
      role="status"
      data-testid="explorer-notice"
      className="flex shrink-0 items-start gap-2 border-t border-subtle px-3 py-2 text-sm text-secondary"
    >
      <Icon
        size={14}
        strokeWidth={1.75}
        aria-hidden
        className={notice.tone === 'error' ? 'mt-px shrink-0 text-error' : 'mt-px shrink-0 text-tertiary'}
      />
      <p className="min-w-0 flex-1">{notice.message}</p>
      <button
        type="button"
        aria-label="Dismiss"
        className="inline-flex size-4.5 shrink-0 items-center justify-center rounded-control text-tertiary hover:bg-hover hover:text-primary"
        onClick={() => useExplorerStore.getState().dismissNotice()}
      >
        <X size={14} strokeWidth={1.75} />
      </button>
    </div>
  );
}

/**
 * When scrolling settles (or the panel resizes) with a row cut in half under the filter box, finish
 * the scroll to the nearest row edge. At the end of the list it can only move up, leaving the cut at
 * the bottom edge, where it reads as "more below".
 */
function useRowSnap(scrollEl: HTMLDivElement | null) {
  useEffect(() => {
    if (!scrollEl) return;
    const snap = () => {
      if (scrollEl.scrollTop <= 0) return;
      const atEnd = scrollEl.scrollTop >= scrollEl.scrollHeight - scrollEl.clientHeight - 1;
      const top = scrollEl.getBoundingClientRect().top;
      for (const row of scrollEl.querySelectorAll<HTMLElement>('[role="treeitem"]')) {
        const rect = row.getBoundingClientRect();
        if (rect.bottom <= top + 0.5) continue;
        const cut = top - rect.top;
        if (cut > 0.5) {
          const delta = atEnd || cut < rect.height / 2 ? -cut : rect.height - cut;
          scrollEl.scrollTo({ top: scrollEl.scrollTop + delta });
        }
        return;
      }
    };
    const resize = new ResizeObserver(snap);
    resize.observe(scrollEl);
    scrollEl.addEventListener('scrollend', snap);
    return () => {
      resize.disconnect();
      scrollEl.removeEventListener('scrollend', snap);
    };
  }, [scrollEl]);
}

/** Explorer sidebar: connections, each connected profile's database tree, and the object filter. */
export function ExplorerPanel() {
  const profiles = useConnectionsStore((s) => s.profiles);
  const loaded = useConnectionsStore((s) => s.loaded);
  const anyConnected = useConnectionsStore((s) => Object.values(s.statuses).some((st) => st.state === 'connected'));
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  useConnectionSync();
  useRowSnap(scrollEl);

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="explorer">
      <div className="flex h-(--tabstrip-height) shrink-0 items-center justify-between border-b border-subtle pr-1.5 pl-3">
        <h2 className="text-sm font-medium text-secondary">Connections</h2>
        <Tooltip label="New connection">
          <Button variant="ghost" size="icon" aria-label="New connection" onClick={() => runCommand('connection.new')}>
            <Plus size={15} strokeWidth={1.75} />
          </Button>
        </Tooltip>
      </div>
      {anyConnected ? <FilterBar /> : null}
      <div ref={setScrollEl} className="min-h-0 flex-1 overflow-auto" onKeyDownCapture={bridgeConnectionKeys}>
        {loaded && profiles.length === 0 ? (
          <EmptyState
            className="pt-16"
            icon={<Server strokeWidth={1.75} />}
            title="No connections yet"
            description="Add a SQL Server connection to browse databases and run queries."
            action={
              <Button variant="default" onClick={() => runCommand('connection.new')}>
                New connection
              </Button>
            }
          />
        ) : (
          <ExplorerScrollContext.Provider value={scrollEl}>
            <ConnectionList renderChildren={renderTree} />
          </ExplorerScrollContext.Provider>
        )}
      </div>
      <NoticeBar />
    </div>
  );
}
