import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ContextMenu, ContextMenuTrigger } from '@shared/ui';
import { useConnectionsStore } from '@features/connections/renderer';
import { useInspectorStore } from '@features/schema-inspector/renderer';
import { inspect } from './actions';
import { ExplorerScrollContext } from './context';
import { useExplorerStore } from './explorerStore';
import { buildRows, parentIndex, type NodeRef, type TreeRow as Row } from './tree';
import { connectionOrder, focusConnectionRow, registerTree, treeFor } from './treeRegistry';
import { TreeMenu } from './TreeMenu';
import { ROW_HEIGHT, TreeRow } from './TreeRow';

/** Offset of `el` inside the scroll container's content, kept current as content above it changes. */
function useScrollMargin(el: HTMLElement | null, scrollEl: HTMLElement | null): number {
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    if (!el || !scrollEl) return;
    const update = () => {
      const m = Math.round(el.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop);
      setMargin((prev) => (prev === m ? prev : m));
    };
    update();
    const ro = new ResizeObserver(update);
    const content = scrollEl.firstElementChild;
    if (content) ro.observe(content);
    return () => ro.disconnect();
  }, [el, scrollEl]);
  return margin;
}

const isInspectable = (ref: NodeRef) => ref.type === 'object' && ref.category !== 'synonym';

/**
 * The database tree of one connected profile, rendered under its connection row. Every visible
 * node is one flattened row; only rows in (or near) the viewport are in the DOM.
 */
export function DatabaseTree({ profileId }: { profileId: string }) {
  const scrollEl = useContext(ExplorerScrollContext);
  const loads = useExplorerStore((s) => s.loads);
  const expanded = useExplorerStore((s) => s.expanded);
  const filters = useExplorerStore((s) => s.filters);
  const selectedId = useExplorerStore((s) => s.selectedId);
  const store = useExplorerStore.getState;
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null);
  const [menuTarget, setMenuTarget] = useState<NodeRef>();
  const pendingFocus = useRef<string | null>(null);

  const { rows, missing } = useMemo(
    () => buildRows(profileId, { loads, expanded, filters }),
    [profileId, loads, expanded, filters],
  );

  useEffect(() => {
    for (const request of missing) void store().load(request);
  }, [missing, store]);

  const margin = useScrollMargin(listEl, scrollEl);
  // Rows are rendered from virtualizer state on every render; nothing memoises its functions.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollEl,
    estimateSize: () => ROW_HEIGHT,
    overscan: 16,
    scrollMargin: margin,
    getItemKey: (i) => rows[i]?.id ?? i,
  });

  const selectedIndex = rows.findIndex((r) => r.id === selectedId);
  const tabbableIndex = selectedIndex >= 0 ? selectedIndex : 0;

  const applyPendingFocus = useCallback(() => {
    const id = pendingFocus.current;
    if (!id || !listEl) return;
    const el = listEl.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`);
    if (el) {
      pendingFocus.current = null;
      el.focus({ preventScroll: true });
    }
  }, [listEl]);

  useEffect(() => {
    applyPendingFocus();
  });

  const select = useCallback(
    (row: Row) => {
      store().select(row.id, row.database ? { profileId, database: row.database } : undefined);
      if (useConnectionsStore.getState().selectedId !== undefined) useConnectionsStore.getState().select(undefined);
    },
    [profileId, store],
  );

  /**
   * Scrolls a row into view keeping the scroll offset on the row grid, so the top row is never cut
   * in half under the filter box (align: 'auto' bottom-aligns to an arbitrary pixel).
   */
  const revealRow = useCallback(
    (index: number) => {
      if (!scrollEl) return;
      const top = margin + index * ROW_HEIGHT;
      const view = scrollEl.clientHeight;
      if (top < scrollEl.scrollTop) scrollEl.scrollTop = top;
      else if (top + ROW_HEIGHT > scrollEl.scrollTop + view) {
        const rows = Math.ceil((top + ROW_HEIGHT - view - margin) / ROW_HEIGHT);
        scrollEl.scrollTop = Math.max(0, margin + rows * ROW_HEIGHT);
      }
    },
    [scrollEl, margin],
  );

  const focusIndex = useCallback(
    (index: number) => {
      const row = rows[index];
      if (!row) return false;
      if (row.ref.type !== 'status') select(row);
      pendingFocus.current = row.id;
      revealRow(index);
      requestAnimationFrame(applyPendingFocus);
      return true;
    },
    [rows, select, revealRow, applyPendingFocus],
  );

  // A focused row can unmount under the user (a "Loading…" row replaced by its children). Chromium
  // fires no blur for that, so a remembered row with focus on <body> means focus fell out: put it back.
  const lastFocus = useRef<{ id: string; index: number } | null>(null);
  useEffect(() => {
    const last = lastFocus.current;
    if (!last || rows.length === 0) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    const index = rows.findIndex((r) => r.id === last.id);
    focusIndex(index >= 0 ? index : Math.min(last.index, rows.length - 1));
  }, [rows, focusIndex]);

  useEffect(
    () =>
      registerTree(profileId, {
        focusFirst: () => focusIndex(0),
        focusLast: () => focusIndex(rows.length - 1),
      }),
    [profileId, focusIndex, rows.length],
  );

  const toggle = useCallback(
    (row: Row) => {
      if (row.expandable) store().setExpanded(row.id, !row.expanded);
    },
    [store],
  );

  const retry = useCallback(
    (row: Row) => {
      if (row.ref.type === 'status' && row.ref.request) void store().load(row.ref.request, { force: true });
    },
    [store],
  );

  const activate = (row: Row) => {
    if (isInspectable(row.ref) && row.ref.type === 'object') inspect(row.ref);
    else toggle(row);
  };

  const indexOfEvent = (e: { target: EventTarget }): number => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-index]');
    return el ? Number(el.dataset.index) : -1;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const index = indexOfEvent(e);
    const row = rows[index];
    if (!row) return;
    switch (e.key) {
      case 'ArrowDown':
        if (index < rows.length - 1) focusIndex(index + 1);
        else {
          const order = connectionOrder();
          const next = order[order.indexOf(profileId) + 1];
          if (next) focusConnectionRow(next);
        }
        break;
      case 'ArrowUp':
        if (index > 0) focusIndex(index - 1);
        else focusConnectionRow(profileId);
        break;
      case 'ArrowRight':
        if (row.expandable && !row.expanded) toggle(row);
        else if (row.expandable && row.expanded) focusIndex(index + 1);
        break;
      case 'ArrowLeft': {
        if (row.expandable && row.expanded) toggle(row);
        else {
          const parent = parentIndex(rows, index);
          if (parent >= 0) focusIndex(parent);
          else focusConnectionRow(profileId);
        }
        break;
      }
      case 'Home':
        focusIndex(0);
        break;
      case 'End':
        focusIndex(rows.length - 1);
        break;
      case 'Enter':
        if (row.ref.type === 'status') retry(row);
        else activate(row);
        break;
      case 'Escape':
        if (useInspectorStore.getState().target) useInspectorStore.getState().close();
        else return;
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const onMouseDown = (e: MouseEvent) => {
    const row = rows[indexOfEvent(e)];
    if (row && row.ref.type !== 'status') select(row);
  };

  const onDoubleClick = (e: MouseEvent) => {
    const row = rows[indexOfEvent(e)];
    if (row && row.ref.type !== 'status') activate(row);
  };

  const onContextMenu = (e: MouseEvent) => {
    const row = rows[indexOfEvent(e)];
    if (!row || row.ref.type === 'status') {
      e.preventDefault();
      return;
    }
    select(row);
    setMenuTarget(row.ref);
  };

  const items = virtualizer.getVirtualItems();
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={setListEl}
          role="group"
          aria-label="Databases"
          data-testid="database-tree"
          data-profile-id={profileId}
          data-row-count={rows.length}
          className="relative"
          style={{ height: virtualizer.getTotalSize() }}
          onKeyDown={onKeyDown}
          onFocus={(e) => {
            const index = indexOfEvent(e);
            const row = rows[index];
            lastFocus.current = row ? { id: row.id, index } : null;
          }}
          onBlur={() => (lastFocus.current = null)}
          onMouseDown={onMouseDown}
          onDoubleClick={onDoubleClick}
          onContextMenu={onContextMenu}
        >
          {items.map((item) => {
            const row = rows[item.index]!;
            return (
              <TreeRow
                key={item.key}
                row={row}
                index={item.index}
                selected={row.id === selectedId}
                tabbable={item.index === tabbableIndex}
                onToggle={toggle}
                onRetry={retry}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  right: 0,
                  transform: `translateY(${item.start - margin}px)`,
                }}
              />
            );
          })}
        </div>
      </ContextMenuTrigger>
      <TreeMenu target={menuTarget} />
    </ContextMenu>
  );
}

/** Moves focus from a connection row into the tree below it (ConnectionList stops at its own rows). */
export function bridgeConnectionKeys(e: KeyboardEvent<HTMLElement>): void {
  const target = e.target as HTMLElement;
  if (target.dataset.testid !== 'connection-row' || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
  const profileId = target.dataset.profileId ?? '';
  if (e.key === 'ArrowDown') {
    const open = target.getAttribute('aria-expanded') === 'true';
    if (open && treeFor(profileId)?.focusFirst()) {
      e.preventDefault();
      e.stopPropagation();
    }
    return;
  }
  const order = connectionOrder();
  const prev = order[order.indexOf(profileId) - 1];
  const prevRow = prev
    ? document.querySelector(`[data-testid="connection-row"][data-profile-id="${CSS.escape(prev)}"]`)
    : null;
  if (prev && prevRow?.getAttribute('aria-expanded') === 'true' && treeFor(prev)?.focusLast()) {
    e.preventDefault();
    e.stopPropagation();
  }
}
