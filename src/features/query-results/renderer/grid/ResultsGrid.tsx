import './grid.css';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import {
  columnResizingFeature,
  columnSizingFeature,
  tableFeatures,
  useTable,
  type ColumnDef,
  type ColumnSizingState,
  type Updater,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp, ArrowUpDown, Info, TriangleAlert } from 'lucide-react';
import { formatColumnType, type CellValue } from '@features/query-execution/contracts';
import type { ResultSetState } from '@features/query-execution/renderer';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  Tooltip,
  cn,
} from '@shared/ui';
import { columnKind, headerLabel, isNumericCell, type ResultColumn } from '../model/cells';
import {
  addCell,
  extendSelection,
  isCellSelected,
  moveSelection,
  range,
  rowSelectionKey,
  selectAll,
  selectCell,
  selectColumns,
  selectedCellCount,
  selectRows,
  selectionShape,
  type CellPos,
  type GridSelection,
  type MoveKey,
} from '../model/selection';
import { nextSort, type SortState } from '../model/sort';
import { buildTsv, buildTsvAsync, type TsvRequest } from '../model/tsv';
import { findMatches, matchIndexFrom, NO_MATCHES, normalizeQuery, type SearchMatches } from '../model/search';
import { estimateColumnWidth, MAX_COLUMN_WIDTH, MIN_COLUMN_WIDTH, WIDTH_SAMPLE_ROWS } from '../model/widths';
import { plural } from '../model/view';
import type { GridUiState } from '../resultsStore';
import { writeClipboardText } from '../clipboard';
import { gridTextMeasure } from './measure';
import { GridRow } from './GridRow';
import { useGridSort } from './useGridSort';
import { ValueInspector, type InspectTarget } from './ValueInspector';

const features = tableFeatures({ columnSizingFeature, columnResizingFeature });
type GridRowData = readonly CellValue[];
/**
 * The table instance only models COLUMNS (definitions, sizing, resizing). Rows are read straight
 * from the append-only array by the virtualizer: building TanStack Row objects for 100k rows on
 * every append would defeat streaming.
 */
const NO_DATA: GridRowData[] = [];
const EMPTY_ROW: GridRowData = [];

export type GridDensity = 'compact' | 'comfortable';
const ROW_HEIGHT: Record<GridDensity, number> = { compact: 22, comfortable: 26 };
const HEADER_HEIGHT: Record<GridDensity, number> = { compact: 26, comfortable: 28 };
/** Copies above this many cells are built in yielding chunks. */
const LARGE_COPY_CELLS = 20_000;
/** While rows stream in, extend find in steps of this many rows (not on every append). */
const SEARCH_STEP_ROWS = 5000;

export type CopyMode = 'selection' | 'selectionWithHeaders' | 'rows' | 'rowsWithHeaders' | 'all' | 'allWithHeaders';

export interface FindStatus {
  count: number;
  /** 0-based index of the current match, -1 when none. */
  current: number;
  capped: boolean;
  searching: boolean;
}

/** Imperative API for the results header (Copy menu, find bar). */
export interface ResultsGridApi {
  copy(mode: CopyMode): Promise<void>;
  selectAll(): void;
  focus(): void;
  findStep(delta: 1 | -1): void;
  selectedCellCount(): number;
}

export interface ResultsGridProps {
  resultSet: ResultSetState;
  /** resultSet.version — re-renders when rows are appended to the same array. */
  version: number;
  density: GridDensity;
  ui: GridUiState;
  onUiChange: (patch: Partial<GridUiState>) => void;
  /** Find query ('' when the find bar is closed). */
  findQuery: string;
  findImmediately?: boolean;
  onFindStatus?: (status: FindStatus) => void;
  onSortingChange?: (sorting: boolean) => void;
  /** Cmd+F inside the grid. */
  onRequestFind?: () => void;
  /** Short feedback ("Copied 12 cells"). */
  onNotify?: (message: string) => void;
  apiRef?: Ref<ResultsGridApi>;
}

type MenuTarget = { kind: 'cell'; row: number; col: number } | { kind: 'header'; col: number } | null;

interface DragState {
  kind: 'cells' | 'rows' | 'cols';
  x: number;
  y: number;
  raf: number;
  last: string;
}

function targetOf(
  el: EventTarget | null,
): { kind: 'cell' | 'gutter' | 'header' | 'corner'; row: number; col: number } | null {
  if (!(el instanceof Element)) return null;
  const hit = el.closest<HTMLElement>('[data-cell],[data-gutter],[data-header],[data-corner]');
  if (!hit) return null;
  if (hit.dataset.cell !== undefined) return { kind: 'cell', row: Number(hit.dataset.r), col: Number(hit.dataset.c) };
  if (hit.dataset.gutter !== undefined) return { kind: 'gutter', row: Number(hit.dataset.gutter), col: 0 };
  if (hit.dataset.header !== undefined) return { kind: 'header', row: 0, col: Number(hit.dataset.c) };
  return { kind: 'corner', row: 0, col: 0 };
}

const MOVE_KEYS: Record<string, MoveKey> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  PageUp: 'pageUp',
  PageDown: 'pageDown',
  Home: 'rowStart',
  End: 'rowEnd',
};

function moveKeyFor(e: React.KeyboardEvent): MoveKey | null {
  const base = MOVE_KEYS[e.key];
  if (!base) return null;
  if (e.metaKey || e.ctrlKey) {
    if (base === 'up') return 'top';
    if (base === 'down') return 'bottom';
    if (base === 'left') return 'rowStart';
    if (base === 'right') return 'rowEnd';
    if (base === 'rowStart') return 'first';
    if (base === 'rowEnd') return 'last';
  }
  return base;
}

/**
 * Virtualised (rows and columns) results grid: sticky header and row-number gutter, column
 * resizing/autosize, rectangular selection, TSV copy, local sort, find and value inspection.
 */
export function ResultsGrid(props: ResultsGridProps) {
  const { resultSet, density, ui, onUiChange, onNotify, onFindStatus, onRequestFind } = props;
  const { rows, done } = resultSet;
  const columns = resultSet.columns as ResultColumn[];
  const rowCount = rows.length;
  const colCount = columns.length;
  const rowHeight = ROW_HEIGHT[density];
  const headerHeight = HEADER_HEIGHT[density];
  const kinds = useMemo(() => columns.map(columnKind), [columns]);
  const gutterWidth = Math.max(40, String(Math.max(rowCount, 1)).length * 7 + 20);

  // ---- columns (TanStack Table: definitions, sizing, resizing) -------------------------------
  const sampleReady = rowCount > 0 || done;
  const estimates = useMemo(() => {
    const measure = gridTextMeasure();
    return columns.map((c, i) => {
      const sample: CellValue[] = [];
      if (sampleReady)
        for (let r = 0; r < Math.min(rows.length, WIDTH_SAMPLE_ROWS); r++) sample.push(rows[r]![i] ?? null);
      return estimateColumnWidth(c, sample, measure);
    });
  }, [columns, rows, sampleReady]);

  const columnDefs = useMemo<ColumnDef<typeof features, GridRowData>[]>(
    () =>
      columns.map((c, i) => ({
        id: String(i),
        header: c.name,
        size: estimates[i],
        minSize: MIN_COLUMN_WIDTH,
        maxSize: MAX_COLUMN_WIDTH,
      })),
    [columns, estimates],
  );

  const sizingRef = useRef(ui.columnSizing);
  useEffect(() => {
    sizingRef.current = ui.columnSizing;
  }, [ui.columnSizing]);
  const onColumnSizingChange = useCallback(
    (updater: Updater<ColumnSizingState>) => {
      const next = typeof updater === 'function' ? updater(sizingRef.current) : updater;
      sizingRef.current = next;
      onUiChange({ columnSizing: next });
    },
    [onUiChange],
  );

  const table = useTable({
    features,
    columns: columnDefs,
    data: NO_DATA,
    state: { columnSizing: ui.columnSizing },
    onColumnSizingChange,
    columnResizeMode: 'onChange',
    enableColumnResizing: true,
  });
  const headers = table.getHeaderGroups()[0]?.headers ?? [];
  const sizes = headers.map((h) => h.getSize());
  const sizesKey = sizes.join(',');

  // ---- local sort (permutation over loaded rows) ----------------------------------------------
  const [sortBase, setSortBase] = useState(rowCount);
  const sort = ui.sort && ui.sort.col < colCount ? ui.sort : null;
  // While streaming, the sort covers the rows loaded when it was requested; once done, all rows.
  const permCount = sort ? (done ? rowCount : Math.min(sortBase, rowCount)) : 0;
  const { perm, pending } = useGridSort(rows, permCount, sortBase, sort, (sort && kinds[sort.col]) ?? 'other', () => {
    onUiChange({ sort: null });
    onNotify?.('Could not sort the loaded rows');
  });
  const { onSortingChange } = props;
  useLayoutEffect(() => {
    if (!pending) return;
    onSortingChange?.(true);
    return () => onSortingChange?.(false);
  }, [pending, onSortingChange]);
  const dataIndex = useCallback((r: number) => (perm && r < perm.length ? perm[r]! : r), [perm]);
  const rowAt = useCallback((r: number): GridRowData => rows[dataIndex(r)] ?? EMPTY_ROW, [rows, dataIndex]);
  const setSort = (next: SortState | null) => {
    setSortBase(rowCount);
    onUiChange({ sort: next });
  };

  // ---- virtualisation -------------------------------------------------------------------------
  const scrollRef = useRef<HTMLDivElement>(null);
  const getScrollElement = useCallback(() => scrollRef.current, []);
  // New key functions invalidate cached item sizes when density / column widths change.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- identity is the point
  const rowKey = useMemo(() => (i: number) => i, [rowHeight]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- identity is the point
  const colKey = useMemo(() => (i: number) => i, [sizesKey]);
  // The app is not built with React Compiler; GridRow's memo props are primitives or stable.
  // eslint-disable-next-line react-hooks/incompatible-library -- see above
  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement,
    estimateSize: () => rowHeight,
    getItemKey: rowKey,
    overscan: 12,
    paddingStart: headerHeight,
    scrollPaddingStart: headerHeight,
  });
  const colVirtualizer = useVirtualizer({
    horizontal: true,
    count: colCount,
    getScrollElement,
    estimateSize: (i) => sizes[i] ?? 100,
    getItemKey: colKey,
    overscan: 2,
    paddingStart: gutterWidth,
    scrollPaddingStart: gutterWidth,
  });
  const rowItems = rowVirtualizer.getVirtualItems();
  const colItems = colVirtualizer.getVirtualItems();
  const totalWidth = colVirtualizer.getTotalSize();
  const totalHeight = Math.max(rowVirtualizer.getTotalSize(), headerHeight);

  const scrollToCell = useCallback(
    (pos: CellPos) => {
      rowVirtualizer.scrollToIndex(pos.row, { align: 'auto' });
      colVirtualizer.scrollToIndex(pos.col, { align: 'auto' });
    },
    [rowVirtualizer, colVirtualizer],
  );

  // ---- selection ------------------------------------------------------------------------------
  const [selection, setSelection] = useState<GridSelection | null>(null);
  const size = useMemo(() => ({ rows: rowCount, cols: colCount }), [rowCount, colCount]);

  // A sort made while streaming is redone over every row on completion (same sort, new permutation): keep the
  // active cell on its row instead of leaving the selection on whatever row moved under it.
  const permRef = useRef({ perm, sort });
  useLayoutEffect(() => {
    const prev = permRef.current;
    permRef.current = { perm, sort };
    const before = prev.perm;
    if (!before || !perm || before === perm || prev.sort !== sort) return;
    setSelection((sel) => {
      if (!sel) return sel;
      const { row, col } = sel.anchor;
      const dataRow = row < before.length ? before[row]! : row;
      const display = perm.indexOf(dataRow);
      return selectCell({ row: display < 0 ? row : display, col });
    });
  }, [perm, sort]);

  // ---- find -----------------------------------------------------------------------------------
  const query = normalizeQuery(props.findQuery);
  const searchRows = done ? rowCount : rowCount - (rowCount % SEARCH_STEP_ROWS);
  const search = useMemo(() => ({ query, rowAt, colCount }), [query, rowAt, colCount]);
  const [readySearch, setReadySearch] = useState<typeof search | null>(null);
  const [found, setFound] = useState<{
    search: typeof search;
    rows: number;
    matches: SearchMatches;
  } | null>(null);
  const [cursor, setCursor] = useState<{ matches: SearchMatches; index: number } | null>(null);
  const previous = found?.search === search && found.rows <= searchRows ? found : undefined;
  const matches = previous?.matches ?? NO_MATCHES;
  const current = cursor && cursor.matches === matches ? cursor.index : -1;
  const searching = query !== '' && previous?.rows !== searchRows;
  const selectionRef = useRef(selection);
  useEffect(() => {
    selectionRef.current = selection;
  }, [selection]);

  const goToMatch = useCallback(
    (m: SearchMatches, index: number) => {
      if (index < 0 || index >= m.count) return;
      const pos = { row: m.rows[index]!, col: m.cols[index]! };
      setCursor({ matches: m, index });
      setSelection(selectCell(pos));
      scrollToCell(pos);
    },
    [scrollToCell],
  );

  useEffect(() => {
    // Debounce typing, not incoming rows: a continuous stream must not postpone the first search.
    if (!search.query) return;
    const timer = setTimeout(() => setReadySearch(search), props.findImmediately ? 0 : 100);
    return () => clearTimeout(timer);
  }, [search, props.findImmediately]);

  useEffect(() => {
    if (readySearch !== search || !searching) return;
    const controller = new AbortController();
    findMatches({ ...search, rowCount: searchRows }, { signal: controller.signal, previous })
      .then((m) => {
        if (controller.signal.aborted) return;
        setFound({ search, rows: searchRows, matches: m });
        // Appending matches never changes the index of the current match or the user's selection.
        if (previous?.matches.count) {
          setCursor((c) => c && { matches: m, index: c.index });
          return;
        }
        const anchor = selectionRef.current?.anchor ?? { row: 0, col: 0 };
        goToMatch(m, matchIndexFrom(m, anchor.row, anchor.col));
      })
      .catch(() => {
        if (!controller.signal.aborted) onNotify?.('Could not search the loaded rows');
      });
    return () => controller.abort();
  }, [search, readySearch, searching, searchRows, previous, goToMatch, onNotify]);

  useEffect(() => {
    onFindStatus?.({ count: matches.count, current, capped: matches.capped, searching });
  }, [onFindStatus, matches, current, searching]);

  const findStep = useCallback(
    (delta: 1 | -1) => {
      if (matches.count === 0) return;
      const anchor = selection?.anchor ?? { row: 0, col: 0 };
      const index =
        current < 0
          ? matchIndexFrom(matches, anchor.row, anchor.col)
          : (current + delta + matches.count) % matches.count;
      goToMatch(matches, index);
    },
    [matches, current, selection, goToMatch],
  );

  // ---- copy -----------------------------------------------------------------------------------
  const copy = useCallback(
    async (mode: CopyMode) => {
      if (colCount === 0) return;
      const headersToo = mode.endsWith('WithHeaders');
      let rowList: ArrayLike<number>;
      let cols: number[];
      let selected: number | undefined;
      let isIncluded: TsvRequest['isIncluded'];
      if (mode === 'all' || mode === 'allWithHeaders') {
        rowList = range(rowCount);
        cols = range(colCount);
      } else {
        if (!selection) return;
        const shape = selectionShape(selection);
        rowList = shape.rows;
        if (mode === 'selection' || mode === 'selectionWithHeaders') {
          cols = shape.cols;
          selected = selectedCellCount(selection);
          if (selected !== rowList.length * cols.length) isIncluded = (r, c) => isCellSelected(selection, r, c);
        } else cols = range(colCount);
      }
      const cells = rowList.length * cols.length;
      const req: TsvRequest = { columns, rowAt, rows: rowList, cols, headers: headersToo, isIncluded };
      const byRows = mode !== 'selection' && mode !== 'selectionWithHeaders';
      try {
        let text: string;
        if (cells > LARGE_COPY_CELLS) {
          onNotify?.(`Copying ${plural(rowList.length, 'row')}…`);
          text = await buildTsvAsync(req, {
            onProgress: (doneRows, total) => onNotify?.(`Copying… ${Math.floor((doneRows / total) * 100)}%`),
          });
        } else {
          text = buildTsv(req);
        }
        await writeClipboardText(text);
        onNotify?.(
          byRows || cells > 1
            ? `Copied ${byRows ? plural(rowList.length, 'row') : plural(selected ?? cells, 'cell')}`
            : 'Copied cell',
        );
      } catch {
        onNotify?.('Could not copy to the clipboard');
      }
    },
    [colCount, rowCount, selection, columns, rowAt, onNotify],
  );

  useImperativeHandle(
    props.apiRef,
    () => ({
      copy,
      selectAll: () => setSelection(selectAll(size)),
      focus: () => scrollRef.current?.focus(),
      findStep,
      selectedCellCount: () => selectedCellCount(selection),
    }),
    [copy, size, findStep, selection],
  );

  // ---- inspector / context menu ---------------------------------------------------------------
  const [inspect, setInspect] = useState<InspectTarget | null>(null);
  const openInspector = (pos: CellPos) => {
    const column = columns[pos.col];
    if (!column || pos.row >= rowCount) return;
    setInspect({ column, value: rowAt(pos.row)[pos.col] ?? null, rowNumber: dataIndex(pos.row) + 1 });
  };
  const [menuTarget, setMenuTarget] = useState<MenuTarget>(null);

  const autosize = (col: number) => {
    const column = columns[col];
    if (!column) return;
    const start = rowItems[0]?.index ?? 0;
    const sample: CellValue[] = [];
    for (let r = start; r < Math.min(rowCount, start + WIDTH_SAMPLE_ROWS); r++) sample.push(rowAt(r)[col] ?? null);
    const width = estimateColumnWidth(column, sample, gridTextMeasure());
    onColumnSizingChange((old) => ({ ...old, [String(col)]: width }));
  };

  // ---- mouse ----------------------------------------------------------------------------------
  const dragRef = useRef<DragState | null>(null);
  useEffect(
    () => () => {
      if (dragRef.current) cancelAnimationFrame(dragRef.current.raf);
    },
    [],
  );

  const startDrag = (kind: DragState['kind'], e: React.MouseEvent) => {
    const el = scrollRef.current;
    if (!el) return;
    const drag: DragState = { kind, x: e.clientX, y: e.clientY, raf: 0, last: '' };
    dragRef.current = drag;
    const onMove = (ev: MouseEvent) => {
      drag.x = ev.clientX;
      drag.y = ev.clientY;
    };
    const onUp = () => {
      cancelAnimationFrame(drag.raf);
      dragRef.current = null;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    const tick = () => {
      const rect = el.getBoundingClientRect();
      const top = rect.top + headerHeight;
      const left = rect.left + gutterWidth;
      const dy = drag.y < top ? drag.y - top : drag.y > rect.bottom ? drag.y - rect.bottom : 0;
      const dx = drag.x < left ? drag.x - left : drag.x > rect.right ? drag.x - rect.right : 0;
      if (kind !== 'cols' && dy) el.scrollTop += Math.max(-40, Math.min(40, dy));
      if (kind !== 'rows' && dx) el.scrollLeft += Math.max(-40, Math.min(40, dx));
      const px = Math.min(Math.max(drag.x, left + 1), rect.right - 14);
      const py = Math.min(Math.max(drag.y, top + 1), rect.bottom - 14);
      const hit = targetOf(document.elementFromPoint(px, py));
      if (hit?.kind === 'cell') {
        const key = `${hit.row}:${hit.col}`;
        if (key !== drag.last) {
          drag.last = key;
          setSelection((prev) => {
            if (!prev) return prev;
            if (kind === 'rows') return selectRows(prev, hit.row, size, { extend: true });
            if (kind === 'cols') return selectColumns(prev, hit.col, size, { extend: true });
            return extendSelection(prev, { row: hit.row, col: hit.col });
          });
        }
      }
      drag.raf = requestAnimationFrame(tick);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    drag.raf = requestAnimationFrame(tick);
  };

  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const hit = targetOf(e.target);
    if (!hit) return;
    const mode = { extend: e.shiftKey, additive: e.metaKey || e.ctrlKey };
    if (hit.kind === 'corner') {
      setSelection(selectAll(size));
      return;
    }
    if (hit.kind === 'cell') {
      const pos = { row: hit.row, col: hit.col };
      setSelection((prev) =>
        mode.extend && prev ? extendSelection(prev, pos) : mode.additive ? addCell(prev, pos) : selectCell(pos),
      );
      startDrag('cells', e);
    } else if (hit.kind === 'gutter') {
      setSelection((prev) => selectRows(prev, hit.row, size, mode));
      startDrag('rows', e);
    } else if (hit.kind === 'header' && rowCount > 0) {
      setSelection((prev) => selectColumns(prev, hit.col, size, mode));
      startDrag('cols', e);
    }
  };

  const onContextMenu = (e: React.MouseEvent) => {
    const hit = targetOf(e.target);
    if (!hit || hit.kind === 'corner') {
      setMenuTarget(null);
      return;
    }
    if (hit.kind === 'header') {
      setMenuTarget({ kind: 'header', col: hit.col });
      return;
    }
    const pos = { row: hit.row, col: hit.kind === 'gutter' ? 0 : hit.col };
    if (hit.kind === 'gutter') {
      if (!selection || !isCellSelected(selection, hit.row, 0)) setSelection(selectRows(null, hit.row, size));
    } else if (!isCellSelected(selection, pos.row, pos.col)) {
      setSelection(selectCell(pos));
    }
    setMenuTarget({ kind: 'cell', ...pos });
  };

  // ---- keyboard -------------------------------------------------------------------------------
  const onKeyDown = (e: React.KeyboardEvent) => {
    const cmd = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (cmd && key === 'a') {
      e.preventDefault();
      setSelection(selectAll(size));
      return;
    }
    if (cmd && key === 'c') {
      e.preventDefault();
      void copy(e.shiftKey ? 'selectionWithHeaders' : 'selection');
      return;
    }
    if (cmd && key === 'f') {
      e.preventDefault();
      onRequestFind?.();
      return;
    }
    if (!cmd && (e.key === 'Enter' || e.key === ' ') && selection) {
      e.preventDefault();
      openInspector(selection.anchor);
      return;
    }
    if (e.key === 'Escape' && selection) {
      setSelection(selectCell(selection.anchor));
      return;
    }
    const move = moveKeyFor(e);
    if (!move) return;
    e.preventDefault();
    const viewport = scrollRef.current?.clientHeight ?? 400;
    const page = Math.max(1, Math.floor((viewport - headerHeight) / rowHeight) - 1);
    const next = moveSelection(selection, move, size, { extend: e.shiftKey, page });
    setSelection(next);
    if (next) scrollToCell(e.shiftKey ? next.focus : next.anchor);
  };

  const onCopyEvent = (e: React.ClipboardEvent) => {
    // Edit ▸ Copy from the native menu while the grid has focus.
    e.preventDefault();
    void copy('selection');
  };

  // ---- render ---------------------------------------------------------------------------------
  const fullColumns = useMemo(() => {
    const set = new Set<number>();
    if (selection && rowCount > 0) {
      for (const r of selection.ranges) {
        if (r.top === 0 && r.bottom === rowCount - 1) for (let c = r.left; c <= r.right; c++) set.add(c);
      }
    }
    return set;
  }, [selection, rowCount]);
  const sortAction = pending ? 'Sorting' : 'Sorted';
  const sortedLabel = sort ? `${sortAction} locally (${sort.dir === 'asc' ? 'ascending' : 'descending'})` : '';
  const anchorRow = selection?.anchor.row ?? -1;
  const matchRow = current >= 0 ? matches.rows[current]! : -1;
  const matchCol = current >= 0 ? matches.cols[current]! : -1;
  const menuCol = menuTarget?.col ?? 0;

  return (
    <div className="relative h-full min-h-0 w-full">
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            ref={scrollRef}
            role="grid"
            aria-label={`Result set ${resultSet.resultIndex + 1}`}
            aria-rowcount={rowCount + 1}
            aria-colcount={colCount + 1}
            aria-multiselectable
            aria-busy={pending}
            tabIndex={0}
            data-testid="results-grid"
            data-rows={rowCount}
            className="results-grid relative h-full w-full overflow-auto font-mono text-sm text-primary"
            onMouseDown={onMouseDown}
            onDoubleClick={(e) => {
              const hit = targetOf(e.target);
              if (hit?.kind === 'cell') openInspector({ row: hit.row, col: hit.col });
            }}
            onContextMenu={onContextMenu}
            onKeyDown={onKeyDown}
            onCopy={onCopyEvent}
          >
            <div className="relative" style={{ width: totalWidth, height: totalHeight }}>
              <div
                role="row"
                aria-rowindex={1}
                className="sticky top-0 z-[2]"
                style={{ height: headerHeight, width: totalWidth }}
              >
                <div
                  data-corner=""
                  title="Select all"
                  className="sticky left-0 z-[3] h-full border-r border-b border-default bg-sidebar"
                  style={{ width: gutterWidth }}
                />
                {colItems.map((item) => {
                  const header = headers[item.index];
                  const column = columns[item.index];
                  if (!header || !column) return null;
                  const label = headerLabel(column);
                  const sorted = sort?.col === item.index ? sort.dir : null;
                  const applied = pending ? null : sorted;
                  const numeric = isNumericCell(kinds[item.index] ?? 'other', null);
                  const warning = column.precisionWarning === true;
                  return (
                    <div
                      key={item.index}
                      role="columnheader"
                      aria-colindex={item.index + 2}
                      aria-sort={applied === 'asc' ? 'ascending' : applied === 'desc' ? 'descending' : undefined}
                      data-header=""
                      data-c={item.index}
                      title={`${label.text}\n${formatColumnType(column)}, column ${item.index + 1}${column.note ? `\n${column.note}` : ''}`}
                      className={cn(
                        'group/h absolute top-0 flex h-full items-center gap-1 border-r border-b border-default bg-sidebar',
                        // Numeric headers align with their right-aligned values; the sort button moves left.
                        numeric ? 'flex-row-reverse pr-2 pl-1' : 'pr-1 pl-2',
                        'font-sans text-sm font-medium text-secondary',
                        fullColumns.has(item.index) && 'bg-selected text-primary',
                      )}
                      style={{ left: item.start, width: item.size }}
                    >
                      <span
                        className={cn(
                          'min-w-0 flex-1 truncate',
                          numeric && 'text-right',
                          label.unnamed && 'font-normal text-tertiary italic',
                        )}
                      >
                        {label.text}
                      </span>
                      {warning || column.note ? (
                        <Tooltip
                          label={
                            <span className="max-w-72">
                              {column.note ??
                                'The driver returns these values as doubles: more than 15 significant digits may be approximate.'}
                            </span>
                          }
                        >
                          <span
                            className={cn('inline-flex shrink-0', warning ? 'text-warning' : 'text-tertiary')}
                            aria-label={warning ? 'Precision warning' : 'Driver note'}
                            data-testid={warning ? 'precision-warning' : 'column-note'}
                          >
                            {warning ? (
                              <TriangleAlert size={14} strokeWidth={1.75} />
                            ) : (
                              <Info size={14} strokeWidth={1.75} />
                            )}
                          </span>
                        </Tooltip>
                      ) : null}
                      <button
                        type="button"
                        data-sort=""
                        aria-label={
                          sorted === 'asc'
                            ? `${sortAction} ascending by ${label.text}. Sort descending`
                            : sorted === 'desc'
                              ? `${sortAction} descending by ${label.text}. Clear sort`
                              : `Sort by ${label.text}`
                        }
                        title={sorted ? `${sortedLabel}. Click to change.` : 'Sort loaded rows locally'}
                        className={cn(
                          'inline-flex size-4 shrink-0 items-center justify-center rounded-control text-tertiary',
                          'opacity-0 group-hover/h:opacity-100 hover:bg-hover hover:text-primary',
                          sorted && 'text-accent opacity-100',
                        )}
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={() => setSort(nextSort(sort, item.index))}
                      >
                        {sorted === 'asc' ? (
                          <ArrowUp size={14} strokeWidth={1.75} />
                        ) : sorted === 'desc' ? (
                          <ArrowDown size={14} strokeWidth={1.75} />
                        ) : (
                          <ArrowUpDown size={14} strokeWidth={1.75} />
                        )}
                      </button>
                      <div
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={`Resize ${label.text}`}
                        data-resizer=""
                        className={cn(
                          'absolute top-0 -right-[3px] z-[1] h-full w-[6px] cursor-col-resize',
                          'hover:bg-accent/50',
                          header.column.getIsResizing() && 'bg-accent/70',
                        )}
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          header.getResizeHandler()(e);
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          autosize(item.index);
                        }}
                      />
                    </div>
                  );
                })}
              </div>
              {rowCount === 0 ? (
                <div
                  className="sticky left-0 px-3 py-2 font-sans text-sm text-tertiary"
                  style={{ width: 'fit-content' }}
                >
                  {done ? 'No rows' : 'Waiting for rows…'}
                </div>
              ) : null}
              {rowItems.map((item) => {
                const r = item.index;
                const dataIdx = dataIndex(r);
                return (
                  <GridRow
                    key={r}
                    displayRow={r}
                    rowNumber={dataIdx + 1}
                    row={rows[dataIdx] ?? EMPTY_ROW}
                    top={item.start}
                    height={rowHeight}
                    width={totalWidth}
                    gutterWidth={gutterWidth}
                    columns={colItems}
                    kinds={kinds}
                    selection={rowSelectionKey(selection, r)}
                    activeCol={anchorRow === r ? selection!.anchor.col : -1}
                    query={query}
                    currentMatchCol={matchRow === r ? matchCol : -1}
                  />
                );
              })}
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="min-w-52">
          {menuTarget?.kind === 'header' ? (
            <>
              <ContextMenuItem onSelect={() => void writeClipboardText(columns[menuCol]?.name ?? '')}>
                Copy column name
              </ContextMenuItem>
              <ContextMenuItem
                onSelect={() => {
                  setSelection(selectColumns(null, menuCol, size));
                }}
                disabled={rowCount === 0}
              >
                Select column
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={() => setSort({ col: menuCol, dir: 'asc' })}>
                Sort ascending (local)
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => setSort({ col: menuCol, dir: 'desc' })}>
                Sort descending (local)
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => setSort(null)} disabled={!sort}>
                Clear sort
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={() => autosize(menuCol)}>Autosize column</ContextMenuItem>
            </>
          ) : (
            <>
              <ContextMenuItem shortcut="CmdOrCtrl+C" disabled={!selection} onSelect={() => void copy('selection')}>
                Copy
              </ContextMenuItem>
              <ContextMenuItem
                shortcut="CmdOrCtrl+Shift+C"
                disabled={!selection}
                onSelect={() => void copy('selectionWithHeaders')}
              >
                Copy with headers
              </ContextMenuItem>
              <ContextMenuItem disabled={!selection} onSelect={() => void copy('rows')}>
                Copy rows
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem
                shortcut="CmdOrCtrl+A"
                disabled={rowCount === 0}
                onSelect={() => setSelection(selectAll(size))}
              >
                Select all
              </ContextMenuItem>
              <ContextMenuItem
                disabled={menuTarget === null}
                onSelect={() => {
                  if (menuTarget) {
                    const pos = { row: menuTarget.kind === 'cell' ? menuTarget.row : 0, col: menuCol };
                    openInspector(pos);
                  }
                }}
              >
                Inspect value
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>
      <div className="results-grid-focus-ring" aria-hidden />
      <ValueInspector
        target={inspect}
        onClose={() => {
          setInspect(null);
          scrollRef.current?.focus();
        }}
      />
    </div>
  );
}
