import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { ChevronDown, Loader2, Plus, X } from 'lucide-react';
import { envColor } from '@shared/environment';
import {
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Tooltip,
  cn,
} from '@shared/ui';
import { runCommand } from '@app/renderer/commands';
import {
  activateTab,
  closeOtherTabs,
  closeTab,
  closeTabsToTheRight,
  duplicateTab,
  focusEditor,
  renameTab,
  saveTab,
} from './actions';
import { isBusyStatus, useTabStatus } from './execution';
import type { QueryTab } from './tabsModel';
import { useTabsStore } from './tabsStore';

const DRAG_THRESHOLD_PX = 4;

/** The tab's share of the context rail: a 2px environment-colored rule along the top edge. */
function EnvRule({ tab, active }: { tab: QueryTab; active: boolean }) {
  if (!tab.environment) return null;
  return (
    <span
      aria-hidden
      data-testid="tab-env-rule"
      className={cn('absolute inset-x-0 top-0 h-0.5', !active && 'opacity-60')}
      style={{ background: envColor(tab.environment, tab.environmentColor) }}
    />
  );
}

function EnvDot({ tab }: { tab: QueryTab }) {
  return (
    <span
      aria-hidden
      className="size-1.5 shrink-0 rounded-full"
      style={{ background: tab.environment ? envColor(tab.environment, tab.environmentColor) : 'var(--text-disabled)' }}
    />
  );
}

function RenameInput({ tab, onDone }: { tab: QueryTab; onDone: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(tab.title);
  const finished = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (commit: boolean) => {
    if (finished.current) return;
    finished.current = true;
    if (commit) renameTab(tab.id, value);
    onDone();
  };
  return (
    <input
      ref={ref}
      aria-label="Tab name"
      value={value}
      maxLength={200}
      onChange={(e) => setValue(e.target.value)}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') finish(false);
      }}
      onBlur={() => finish(true)}
      className="h-5 w-full min-w-16 rounded-[3px] border border-focus bg-input px-1 text-sm text-primary outline-none"
    />
  );
}

interface TabProps {
  tab: QueryTab;
  index: number;
  active: boolean;
  /** Holds the roving tabindex (the active tab unless arrow keys moved focus). */
  tabbable: boolean;
  isLast: boolean;
  dragging: boolean;
  renaming: boolean;
  onRename(id: string | null): void;
  onPointerDown(e: ReactPointerEvent<HTMLDivElement>, id: string): void;
  onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>, id: string): void;
  onFocus(id: string): void;
  register(id: string, el: HTMLDivElement | null): void;
}

function Tab({
  tab,
  active,
  tabbable,
  isLast,
  dragging,
  renaming,
  onRename,
  onPointerDown,
  onKeyDown,
  onFocus,
  register,
}: TabProps) {
  const running = isBusyStatus(useTabStatus(tab.id));
  const label = `${tab.title}${tab.dirty ? ', unsaved changes' : ''}${running ? ', running' : ''}`;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={(el) => register(tab.id, el)}
          role="tab"
          aria-selected={active}
          aria-label={label}
          tabIndex={tabbable ? 0 : -1}
          data-testid="query-tab"
          data-tab-id={tab.id}
          data-dirty={tab.dirty ? 'true' : undefined}
          title={tab.filePath ?? tab.title}
          onPointerDown={(e) => onPointerDown(e, tab.id)}
          onAuxClick={(e) => {
            if (e.button === 1) {
              e.preventDefault();
              void closeTab(tab.id);
            }
          }}
          onDoubleClick={() => onRename(tab.id)}
          onFocus={() => onFocus(tab.id)}
          onKeyDown={(e) => onKeyDown(e, tab.id)}
          className={cn(
            'group relative flex h-full max-w-56 min-w-28 shrink-0 cursor-default items-center gap-2 border-r border-default pr-1.5 pl-3 text-sm select-none',
            'focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-focus',
            active ? 'bg-surface text-primary' : 'text-secondary hover:bg-hover hover:text-primary',
            dragging && 'opacity-60',
          )}
        >
          {active ? <span aria-hidden className="absolute inset-x-0 -bottom-px h-px bg-surface" /> : null}
          <EnvRule tab={tab} active={active} />
          {running ? (
            <Loader2
              aria-hidden
              size={14}
              strokeWidth={1.75}
              className="-ml-0.5 shrink-0 animate-spin text-secondary"
            />
          ) : null}
          {renaming ? (
            <RenameInput tab={tab} onDone={() => onRename(null)} />
          ) : (
            <span className="truncate" data-testid="query-tab-title">
              {tab.title}
            </span>
          )}
          {/* One slot: the unsaved dot, replaced by the close button on hover (and always × when clean + active). */}
          <button
            type="button"
            aria-label={`Close ${tab.title}`}
            tabIndex={-1}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              void closeTab(tab.id);
            }}
            className={cn(
              'ml-auto inline-flex size-4 shrink-0 items-center justify-center rounded-[3px]',
              'hover:bg-pressed hover:text-primary',
              active ? 'text-primary' : 'text-secondary',
              !active && !tab.dirty && 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
            )}
          >
            {tab.dirty ? (
              <span aria-hidden data-testid="dirty-dot" className="size-2 rounded-full bg-current group-hover:hidden" />
            ) : null}
            <X size={14} strokeWidth={1.75} className={cn(tab.dirty && 'hidden group-hover:block')} />
          </button>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => onRename(tab.id)}>Rename</ContextMenuItem>
        <ContextMenuItem onSelect={() => duplicateTab(tab.id)}>Duplicate</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => void saveTab(tab.id)}>Save</ContextMenuItem>
        <ContextMenuItem onSelect={() => void saveTab(tab.id, { as: true })}>Save as…</ContextMenuItem>
        {tab.filePath ? (
          <ContextMenuItem onSelect={() => void navigator.clipboard.writeText(tab.filePath ?? '')}>
            Copy file path
          </ContextMenuItem>
        ) : null}
        <ContextMenuSeparator />
        <ContextMenuItem shortcut="CmdOrCtrl+W" onSelect={() => void closeTab(tab.id)}>
          Close
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void closeOtherTabs(tab.id)}>Close others</ContextMenuItem>
        <ContextMenuItem disabled={isLast} onSelect={() => void closeTabsToTheRight(tab.id)}>
          Close to the right
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

interface DragState {
  id: string;
  pointerId: number;
  startX: number;
  active: boolean;
  /** The pointerdown switched tabs (focus the editor on release, unless it became a drag). */
  switched: boolean;
  /** Insertion index in the current list (0..tabs.length). */
  insertAt: number;
  /** Drop indicator x, relative to the scroller content. */
  indicatorLeft?: number;
}

/** Query tab strip (32px): environment rule, running spinner, title, unsaved dot / close; drag to reorder. */
export function TabStrip() {
  const tabs = useTabsStore((s) => s.tabs);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const moveTab = useTabsStore((s) => s.moveTab);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [fade, setFade] = useState({ left: false, right: false });
  const scrollerRef = useRef<HTMLDivElement>(null);
  const tabEls = useRef(new Map<string, HTMLDivElement>());

  const register = (id: string, el: HTMLDivElement | null) => {
    if (el) tabEls.current.set(id, el);
    else tabEls.current.delete(id);
  };

  const updateFade = () => {
    const el = scrollerRef.current;
    if (!el) return;
    setFade({ left: el.scrollLeft > 1, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 1 });
  };

  useLayoutEffect(() => {
    tabEls.current.get(activeTabId)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    updateFade();
  }, [activeTabId, tabs.length]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(updateFade);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const rovingId = focusId && tabs.some((t) => t.id === focusId) ? focusId : activeTabId;

  const onRename = (id: string | null) => {
    setRenamingId(id);
    if (!id) focusEditor();
  };

  const focusTab = (id: string, nextFrame = false) => {
    setFocusId(id);
    if (nextFrame) requestAnimationFrame(() => tabEls.current.get(id)?.focus());
    else tabEls.current.get(id)?.focus();
  };

  /** ARIA tablist with manual activation: arrows/Home/End move focus, Enter/Space activate. */
  const onTabKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>, id: string) => {
    if (renamingId || e.target !== e.currentTarget) return;
    const index = tabs.findIndex((t) => t.id === id);
    const step = (delta: number) => tabs[(index + delta + tabs.length) % tabs.length]?.id;
    let move: string | undefined;
    switch (e.key) {
      case 'ArrowRight':
        move = step(1);
        break;
      case 'ArrowLeft':
        move = step(-1);
        break;
      case 'Home':
        move = tabs[0]?.id;
        break;
      case 'End':
        move = tabs.at(-1)?.id;
        break;
      case 'Enter':
        activateTab(id);
        focusEditor();
        break;
      case ' ':
        activateTab(id);
        break;
      case 'F2':
        onRename(id);
        break;
      case 'Delete':
      case 'Backspace': {
        const neighbour = tabs[index + 1]?.id ?? tabs[index - 1]?.id;
        // After closeTab's own focusEditor() frame.
        void closeTab(id).then((closed) => {
          if (closed && neighbour) focusTab(neighbour, true);
        });
        break;
      }
      case 'w':
        // File ▸ Close Tab (Cmd+W) closes the active tab: make the focused tab the active one first.
        if (e.metaKey || e.ctrlKey) activateTab(id);
        return;
      default:
        return;
    }
    e.preventDefault();
    if (move) focusTab(move);
  };

  const insertionIndex = (clientX: number) =>
    tabs.filter((t) => {
      const rect = tabEls.current.get(t.id)?.getBoundingClientRect();
      return rect ? rect.left + rect.width / 2 < clientX : false;
    }).length;

  const onTabPointerDown = (e: ReactPointerEvent<HTMLDivElement>, id: string) => {
    if (e.button !== 0) return;
    const switched = id !== activeTabId;
    activateTab(id);
    if (renamingId === id) return;
    setDrag({ id, pointerId: e.pointerId, startX: e.clientX, active: false, switched, insertAt: -1 });
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (!drag.active && Math.abs(e.clientX - drag.startX) < DRAG_THRESHOLD_PX) return;
    const scroller = scrollerRef.current;
    if (!scroller) return;
    if (!drag.active) scroller.setPointerCapture(e.pointerId);
    const insertAt = insertionIndex(e.clientX);
    const before = tabs[insertAt - 1];
    const after = tabs[insertAt];
    const rect = tabEls.current.get((before ?? after)?.id ?? '')?.getBoundingClientRect();
    const base = scroller.getBoundingClientRect().left - scroller.scrollLeft;
    const indicatorLeft = rect ? (before ? rect.right : rect.left) - base - 1 : undefined;
    setDrag({ ...drag, active: true, insertAt, indicatorLeft });
  };

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>, commit: boolean) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (drag.active && commit) {
      const from = tabs.findIndex((t) => t.id === drag.id);
      const to = from < drag.insertAt ? drag.insertAt - 1 : drag.insertAt;
      if (from !== -1 && to !== from) moveTab(drag.id, to);
    }
    if (scrollerRef.current?.hasPointerCapture(e.pointerId)) scrollerRef.current.releasePointerCapture(e.pointerId);
    setDrag(null);
    if (!drag.active && commit && drag.switched) focusEditor();
  };

  return (
    <div className="flex h-(--tabstrip-height) shrink-0 items-stretch border-b border-default bg-sidebar">
      <div className="relative flex min-w-0 items-stretch">
        <div
          ref={scrollerRef}
          role="tablist"
          aria-label="Query tabs"
          data-testid="tab-strip"
          className="relative flex min-w-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden items-stretch overflow-x-auto overflow-y-hidden"
          onScroll={updateFade}
          onWheel={(e) => {
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && scrollerRef.current)
              scrollerRef.current.scrollLeft += e.deltaY;
          }}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => endDrag(e, true)}
          onPointerCancel={(e) => endDrag(e, false)}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusId(null);
          }}
        >
          {tabs.map((tab, index) => (
            <Tab
              key={tab.id}
              tab={tab}
              index={index}
              active={tab.id === activeTabId}
              tabbable={tab.id === rovingId}
              isLast={index === tabs.length - 1}
              dragging={drag?.active === true && drag.id === tab.id}
              renaming={renamingId === tab.id}
              onRename={onRename}
              onPointerDown={onTabPointerDown}
              onKeyDown={onTabKeyDown}
              onFocus={setFocusId}
              register={register}
            />
          ))}
          {drag?.active && drag.indicatorLeft !== undefined ? (
            <span
              aria-hidden
              data-testid="tab-drop-indicator"
              className="pointer-events-none absolute inset-y-1 z-10 w-0.5 rounded-full bg-accent"
              style={{ left: drag.indicatorLeft }}
            />
          ) : null}
        </div>
        {fade.left ? (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 left-0 w-6 bg-linear-to-r from-sidebar to-transparent"
          />
        ) : null}
        {fade.right ? (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-linear-to-l from-sidebar to-transparent"
          />
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-0.5 px-1">
        <Tooltip label="New query" shortcut="CmdOrCtrl+N">
          <Button variant="ghost" size="icon" aria-label="New query" onClick={() => runCommand('file.newQuery')}>
            <Plus size={15} strokeWidth={1.75} />
          </Button>
        </Tooltip>
      </div>
      <div className="flex-1" />
      {fade.left || fade.right ? (
        <div className="flex shrink-0 items-center px-1">
          <DropdownMenu>
            <Tooltip label="All tabs">
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="All tabs">
                  <ChevronDown size={14} strokeWidth={1.75} />
                </Button>
              </DropdownMenuTrigger>
            </Tooltip>
            <DropdownMenuContent align="end" className="max-h-96 min-w-56 overflow-y-auto">
              {tabs.map((tab) => (
                <DropdownMenuItem
                  key={tab.id}
                  onSelect={() => {
                    activateTab(tab.id);
                    focusEditor();
                  }}
                  className={cn(tab.id === activeTabId && 'font-medium')}
                >
                  <EnvDot tab={tab} />
                  <span className="truncate">{tab.title}</span>
                  {tab.dirty ? (
                    <span aria-hidden className="ml-auto size-1.5 shrink-0 rounded-full bg-secondary" />
                  ) : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ) : null}
    </div>
  );
}
