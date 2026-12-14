import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Copy,
  Loader2,
  Maximize2,
  Minimize2,
  Rows3,
  Search,
  TriangleAlert,
  X,
} from 'lucide-react';
import { formatDuration } from '@shared/format';
import type { TabExecution } from '@features/query-execution/renderer';
import { registerCommand } from '@app/renderer/commands';
import { useSettingsStore } from '@features/settings/renderer';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyState,
  Input,
  Kbd,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tooltip,
  cn,
} from '@shared/ui';
import { ResultsGrid, type CopyMode, type FindStatus, type ResultsGridApi } from './grid/ResultsGrid';
import { MessagesPanel } from './MessagesPanel';
import { headerLabel } from './model/cells';
import {
  autoView,
  errorCount,
  formatCount,
  isRunning,
  parseViewKey,
  plural,
  resultTabLabel,
  runningStatusText,
  truncationCause,
  truncationText,
  viewKey,
} from './model/view';
import {
  EMPTY_GRID_UI,
  copyFromGrid,
  selectTabUi,
  setGridCopier,
  useResultsStore,
  type GridUiState,
  type ResultsToolbarContext,
} from './resultsStore';

const NO_FIND: FindStatus = { count: 0, current: -1, capped: false, searching: false };

interface FindState {
  tabId?: string;
  open: boolean;
  query: string;
  immediate?: boolean;
}
const CLOSED_FIND: FindState = { open: false, query: '' };

export interface ResultsViewProps {
  tabId: string | undefined;
  execution: TabExecution | undefined;
  maximized: boolean;
  onToggleMaximize: () => void;
}

/**
 * Results region for one query tab: result-set tabs + Messages, execution state, find, copy,
 * toolbar extras (exports) and maximise. Presentational over a TabExecution.
 */
export function ResultsView({ tabId, execution, maximized, onToggleMaximize }: ResultsViewProps) {
  const executionId = execution?.executionId;
  const tabUi = useResultsStore(selectTabUi(tabId, executionId));
  const setView = useResultsStore((s) => s.setView);
  const setGridUi = useResultsStore((s) => s.setGridUi);
  const toolbarItems = useResultsStore((s) => s.toolbarItems);
  const density = useSettingsStore((s) => s.settings.gridDensity);
  const openSettings = useSettingsStore((s) => s.setDialogOpen);

  const resultSets = execution?.resultSets ?? [];
  let view = tabUi?.view ?? autoView(execution);
  if (view.kind === 'result' && view.index > 0 && view.index >= resultSets.length) view = { kind: 'result', index: 0 };
  const activeSet = view.kind === 'result' ? (resultSets[view.index] ?? null) : null;
  const running = isRunning(execution);
  const errors = errorCount(execution);

  const gridApi = useRef<ResultsGridApi>(null);
  // Find belongs to the query tab it was opened in; another tab (same mounted view) starts closed.
  const [findState, setFindState] = useState<FindState>(CLOSED_FIND);
  const find = findState.tabId === tabId ? findState : CLOSED_FIND;
  const setFind = useCallback((next: Omit<FindState, 'tabId'>) => setFindState({ ...next, tabId }), [tabId]);
  const [findStatus, setFindStatus] = useState<FindStatus>(NO_FIND);
  const [sorting, setSorting] = useState(false);
  const findInputRef = useRef<HTMLInputElement>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const notify = useCallback((message: string) => {
    clearTimeout(noticeTimer.current);
    setNotice(message);
    if (!message.endsWith('…') && !message.endsWith('%')) {
      noticeTimer.current = setTimeout(() => setNotice(null), 2200);
    }
  }, []);
  useEffect(() => () => clearTimeout(noticeTimer.current), []);

  const openFind = useCallback(() => {
    setFindState((f) => ({ open: true, query: f.tabId === tabId ? f.query : '', tabId }));
    requestAnimationFrame(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    });
  }, [tabId]);
  const panelRef = useRef<HTMLDivElement>(null);
  // Edit > Find goes to the results while focus is inside them (the editor handles it otherwise).
  useEffect(
    () => registerCommand('edit.find', openFind, () => panelRef.current?.contains(document.activeElement) === true),
    [openFind],
  );
  const closeFind = () => {
    setFind({ open: false, query: '' });
    setFindStatus(NO_FIND);
    gridApi.current?.focus();
  };

  const chooseView = (key: string) => {
    if (tabId && executionId) setView(tabId, executionId, parseViewKey(key));
  };

  const gridUi: GridUiState = (activeSet && tabUi?.grids[activeSet.resultIndex]) || EMPTY_GRID_UI;
  const onGridUiChange = useCallback(
    (patch: Partial<GridUiState>) => {
      if (tabId && executionId && activeSet) setGridUi(tabId, executionId, activeSet.resultIndex, patch);
    },
    [tabId, executionId, activeSet, setGridUi],
  );

  useEffect(() => (tabId ? setGridCopier(tabId, async (mode) => gridApi.current?.copy(mode)) : undefined), [tabId]);
  const toolbarContext: ResultsToolbarContext | null =
    tabId && execution
      ? { tabId, execution, resultSet: activeSet, running, copy: (mode: CopyMode) => copyFromGrid(tabId, mode) }
      : null;
  const sortedColumn = gridUi.sort && activeSet ? activeSet.columns[gridUi.sort.col] : undefined;
  const previewLimit = execution?.previewLimit ?? Number.POSITIVE_INFINITY;
  const banner = activeSet ? truncationText(activeSet, previewLimit) : null;
  const bannerCause = activeSet ? truncationCause(activeSet, previewLimit) : null;

  return (
    <Tabs
      ref={panelRef}
      value={viewKey(view)}
      onValueChange={chooseView}
      className="flex h-full min-h-0 flex-col bg-surface"
      data-testid="results-panel"
      data-status={execution?.status ?? 'idle'}
      data-execution-id={executionId}
    >
      <div
        className="flex h-7 shrink-0 items-center gap-2 border-b border-subtle pr-1 pl-3"
        onDoubleClick={(e) => {
          if (e.target === e.currentTarget) onToggleMaximize();
        }}
      >
        <TabsList aria-label="Result views" className="results-tabs-scroll min-w-0 overflow-x-auto">
          {resultSets.length === 0 ? (
            <TabsTrigger value="result-0" className="shrink-0 whitespace-nowrap">
              Results
            </TabsTrigger>
          ) : (
            resultSets.map((rs, i) => (
              <TabsTrigger
                key={i}
                value={`result-${i}`}
                className="shrink-0 whitespace-nowrap tabular-nums"
                data-testid="result-tab"
              >
                {resultTabLabel(i, resultSets.length, rs.rows.length)}
                {rs.truncated ? (
                  <span className="text-warning" aria-label="Truncated">
                    <TriangleAlert size={14} strokeWidth={1.75} />
                  </span>
                ) : null}
              </TabsTrigger>
            ))
          )}
          <TabsTrigger value="messages" className="shrink-0 whitespace-nowrap" data-testid="messages-tab">
            Messages
            {errors > 0 ? (
              <span
                className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-error-soft px-1 text-2xs font-semibold text-error tabular-nums"
                aria-label={plural(errors, 'error')}
              >
                {errors}
              </span>
            ) : null}
          </TabsTrigger>
        </TabsList>

        <div className="ml-auto flex shrink-0 items-center gap-1" onDoubleClick={(e) => e.stopPropagation()}>
          {sortedColumn && gridUi.sort ? (
            <span className="mr-1 inline-flex items-center gap-1 text-xs text-secondary" data-testid="sorted-locally">
              {sorting ? 'Sorting locally by' : 'Sorted locally by'} {headerLabel(sortedColumn).text}
              {gridUi.sort.dir === 'asc' ? (
                <ArrowUp size={14} strokeWidth={1.75} />
              ) : (
                <ArrowDown size={14} strokeWidth={1.75} />
              )}
              <button
                type="button"
                aria-label="Clear local sort"
                className="inline-flex size-4 items-center justify-center rounded-control text-tertiary hover:bg-hover hover:text-primary"
                onClick={() => onGridUiChange({ sort: null })}
              >
                <X size={14} strokeWidth={1.75} />
              </button>
            </span>
          ) : null}
          <ExecutionIndicator execution={execution} notice={notice} />
          {find.open && activeSet ? (
            <FindBar
              inputRef={findInputRef}
              query={find.query}
              status={findStatus}
              onQuery={(query, immediate) => setFind({ open: true, query, immediate })}
              onStep={(d) => gridApi.current?.findStep(d)}
              onClose={closeFind}
            />
          ) : null}
          {toolbarContext
            ? toolbarItems.map((item) => <ToolbarSlot key={item.id}>{item.render(toolbarContext)}</ToolbarSlot>)
            : null}
          {activeSet && !find.open ? (
            <Tooltip label="Find in loaded rows" shortcut="CmdOrCtrl+F">
              <Button variant="ghost" size="icon-sm" aria-label="Find in loaded rows" onClick={openFind}>
                <Search size={14} strokeWidth={1.75} />
              </Button>
            </Tooltip>
          ) : null}
          <CopyMenu disabled={!activeSet} onCopy={(mode) => void gridApi.current?.copy(mode)} />
          <Tooltip label={maximized ? 'Restore panel' : 'Maximize results'}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={maximized ? 'Restore panel' : 'Maximize results'}
              onClick={onToggleMaximize}
            >
              {maximized ? <Minimize2 size={14} strokeWidth={1.75} /> : <Maximize2 size={14} strokeWidth={1.75} />}
            </Button>
          </Tooltip>
        </div>
      </div>

      {resultSets.length === 0 ? (
        <TabsContent value="result-0" className="flex items-center justify-center overflow-hidden">
          <ResultsEmptyState execution={execution} />
        </TabsContent>
      ) : (
        resultSets.map((rs, i) => (
          <TabsContent key={i} value={`result-${i}`} className="flex min-h-0 flex-col overflow-hidden">
            {banner && activeSet === rs ? (
              <TruncationBanner
                text={banner}
                onOpenSettings={bannerCause === 'preview' ? () => openSettings(true) : undefined}
              />
            ) : null}
            {activeSet === rs && executionId ? (
              <div className="min-h-0 flex-1">
                <ResultsGrid
                  key={`${executionId}:${rs.resultIndex}`}
                  apiRef={gridApi}
                  resultSet={rs}
                  version={rs.version}
                  density={density}
                  ui={gridUi}
                  onUiChange={onGridUiChange}
                  findQuery={find.open ? find.query : ''}
                  findImmediately={find.immediate}
                  onFindStatus={setFindStatus}
                  onSortingChange={setSorting}
                  onRequestFind={openFind}
                  onNotify={notify}
                />
              </div>
            ) : null}
          </TabsContent>
        ))
      )}
      <TabsContent value="messages" className="min-h-0 overflow-hidden">
        {tabId ? <MessagesPanel key={executionId} tabId={tabId} execution={execution} onNotify={notify} /> : null}
      </TabsContent>
    </Tabs>
  );
}

function ToolbarSlot({ children }: { children: ReactNode }) {
  return <div className="flex items-center">{children}</div>;
}

function ResultsEmptyState({ execution }: { execution: TabExecution | undefined }) {
  if (!execution) {
    return (
      <EmptyState
        icon={<Rows3 strokeWidth={1.75} />}
        title="No results yet"
        description="Run a query to see its results here."
        action={
          <span className="inline-flex items-center gap-1.5 text-xs text-tertiary">
            Run <Kbd shortcut="CmdOrCtrl+Enter" className="text-secondary" />
          </span>
        }
      />
    );
  }
  if (isRunning(execution)) {
    return (
      <EmptyState
        icon={<Loader2 strokeWidth={1.75} className="animate-spin" />}
        title="Waiting for results"
        description={runningStatusText(execution)}
      />
    );
  }
  if (execution.status === 'failed') {
    return <EmptyState title="The query failed before returning results" description="Details are in Messages." />;
  }
  if (execution.status === 'cancelled') {
    return <EmptyState title="Query cancelled" description="No result sets were returned before cancellation." />;
  }
  return (
    <EmptyState
      title="Query completed. No result sets were returned."
      description={
        execution.rowsAffected !== undefined ? `${plural(execution.rowsAffected, 'row')} affected.` : undefined
      }
    />
  );
}

function TruncationBanner({ text, onOpenSettings }: { text: string; onOpenSettings?: () => void }) {
  return (
    <div
      role="status"
      data-testid="truncation-banner"
      className="flex h-7 shrink-0 items-center gap-2 border-b border-subtle bg-warning/10 px-3 text-sm text-primary"
    >
      <TriangleAlert size={14} strokeWidth={1.75} className="shrink-0 text-warning" />
      <span className="min-w-0 truncate tabular-nums" title={text}>
        {text}
      </span>
      {onOpenSettings ? (
        <Button variant="ghost" size="sm" className="ml-auto text-accent" onClick={onOpenSettings}>
          Open Settings
        </Button>
      ) : null}
    </div>
  );
}

function ExecutionIndicator({ execution, notice }: { execution: TabExecution | undefined; notice: string | null }) {
  if (notice) {
    return (
      <span className="px-1 text-xs text-secondary tabular-nums" role="status" data-testid="results-notice">
        {notice}
      </span>
    );
  }
  if (!execution) return null;
  if (isRunning(execution)) {
    return (
      <span
        className="inline-flex items-center gap-1.5 px-1 text-xs text-secondary"
        role="status"
        data-testid="execution-state"
      >
        <Loader2 size={14} strokeWidth={1.75} className="animate-spin text-accent" />
        <span className="tabular-nums">{runningStatusText(execution)}</span>
        <Elapsed startedAt={execution.startedAt} />
      </span>
    );
  }
  const duration = execution.durationMs !== undefined ? formatDuration(execution.durationMs) : null;
  const rows = execution.resultSets.reduce((n, rs) => n + rs.rows.length, 0);
  const label =
    execution.status === 'failed'
      ? 'Failed'
      : execution.status === 'cancelled'
        ? 'Cancelled'
        : execution.resultSets.length > 0
          ? plural(rows, 'row')
          : 'Completed';
  return (
    <span
      className={cn(
        'px-1 text-xs tabular-nums',
        execution.status === 'failed'
          ? 'text-error'
          : execution.status === 'cancelled'
            ? 'text-warning'
            : 'text-tertiary',
      )}
      data-testid="execution-state"
    >
      {duration ? `${label} in ${duration}` : label}
    </span>
  );
}

function Elapsed({ startedAt }: { startedAt: string }) {
  const start = Date.parse(startedAt);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, []);
  return <span className="min-w-8 text-tertiary tabular-nums">{formatDuration(Math.max(0, now - start))}</span>;
}

function FindBar({
  inputRef,
  query,
  status,
  onQuery,
  onStep,
  onClose,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  query: string;
  status: FindStatus;
  onQuery: (query: string, immediate: boolean) => void;
  onStep: (delta: 1 | -1) => void;
  onClose: () => void;
}) {
  const countText = !query
    ? ''
    : status.searching && status.count === 0
      ? 'Searching…'
      : status.count === 0
        ? 'No matches'
        : `${status.current >= 0 ? formatCount(status.current + 1) : '–'} of ${formatCount(status.count)}${status.capped ? '+' : ''}`;
  return (
    <div className="flex items-center gap-1" role="search" data-testid="results-find">
      <div className="relative">
        <Input
          ref={inputRef}
          value={query}
          aria-label="Find in loaded rows"
          placeholder="Find in loaded rows"
          className="h-5 w-48 pr-16 text-xs"
          onChange={(e) => {
            const pasted = e.nativeEvent instanceof InputEvent && e.nativeEvent.inputType === 'insertFromPaste';
            onQuery(e.target.value, pasted || e.target.value.length > query.length + 1);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onStep(e.shiftKey ? -1 : 1);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            }
          }}
        />
        <span
          className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-2xs text-tertiary tabular-nums"
          data-testid="results-find-count"
        >
          {countText}
        </span>
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Previous match"
        disabled={status.count === 0}
        onClick={() => onStep(-1)}
      >
        <ArrowUp size={14} strokeWidth={1.75} />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Next match"
        disabled={status.count === 0}
        onClick={() => onStep(1)}
      >
        <ArrowDown size={14} strokeWidth={1.75} />
      </Button>
      <Button variant="ghost" size="icon-sm" aria-label="Close find" onClick={onClose}>
        <X size={14} strokeWidth={1.75} />
      </Button>
    </div>
  );
}

function CopyMenu({ disabled, onCopy }: { disabled: boolean; onCopy: (mode: CopyMode) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <Button variant="ghost" size="sm" className="h-5 gap-1 px-1.5" aria-label="Copy options">
          <Copy size={14} strokeWidth={1.75} />
          Copy
          <ChevronDown size={14} strokeWidth={1.75} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        <DropdownMenuItem shortcut="CmdOrCtrl+C" onSelect={() => onCopy('selection')}>
          Copy selection
        </DropdownMenuItem>
        <DropdownMenuItem shortcut="CmdOrCtrl+Shift+C" onSelect={() => onCopy('selectionWithHeaders')}>
          Copy selection with headers
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onCopy('rows')}>Copy selected rows</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => onCopy('all')}>Copy all loaded rows</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onCopy('allWithHeaders')}>Copy all loaded rows with headers</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
