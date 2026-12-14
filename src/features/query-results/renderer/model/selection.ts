/**
 * Grid selection model in DISPLAY coordinates (after local sorting). Pure and immutable.
 *
 * - `anchor` is the active cell (outlined); `focus` is the moving corner of the last range
 *   (shift+click / shift+arrows / drag extend from anchor to focus).
 * - `ranges` are inclusive rectangles; Cmd+click adds ranges. The last range is the active one.
 */
export interface CellPos {
  row: number;
  col: number;
}

export interface CellRange {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

export interface GridSelection {
  ranges: CellRange[];
  anchor: CellPos;
  focus: CellPos;
}

export interface GridSize {
  rows: number;
  cols: number;
}

export function rangeOf(a: CellPos, b: CellPos): CellRange {
  return {
    top: Math.min(a.row, b.row),
    bottom: Math.max(a.row, b.row),
    left: Math.min(a.col, b.col),
    right: Math.max(a.col, b.col),
  };
}

export function selectCell(pos: CellPos): GridSelection {
  return { ranges: [rangeOf(pos, pos)], anchor: pos, focus: pos };
}

/** Shift+click / drag / shift+arrow: the last range spans anchor → pos. */
export function extendSelection(sel: GridSelection, pos: CellPos): GridSelection {
  return { ranges: [...sel.ranges.slice(0, -1), rangeOf(sel.anchor, pos)], anchor: sel.anchor, focus: pos };
}

/** Cmd+click on a cell: add a new single-cell range and make it active. */
export function addCell(sel: GridSelection | null, pos: CellPos): GridSelection {
  return { ranges: [...(sel?.ranges ?? []), rangeOf(pos, pos)], anchor: pos, focus: pos };
}

/** Row-number gutter. `extend` keeps the anchor row; `additive` adds a range (Cmd). */
export function selectRows(
  sel: GridSelection | null,
  row: number,
  size: GridSize,
  mode: { extend?: boolean; additive?: boolean } = {},
): GridSelection {
  const lastCol = Math.max(0, size.cols - 1);
  if (mode.extend && sel) {
    const range = {
      top: Math.min(sel.anchor.row, row),
      bottom: Math.max(sel.anchor.row, row),
      left: 0,
      right: lastCol,
    };
    return { ranges: [...sel.ranges.slice(0, -1), range], anchor: sel.anchor, focus: { row, col: lastCol } };
  }
  const range = { top: row, bottom: row, left: 0, right: lastCol };
  const anchor = { row, col: 0 };
  return {
    ranges: mode.additive && sel ? [...sel.ranges, range] : [range],
    anchor,
    focus: { row, col: lastCol },
  };
}

/** Column header. Same modifiers as rows. */
export function selectColumns(
  sel: GridSelection | null,
  col: number,
  size: GridSize,
  mode: { extend?: boolean; additive?: boolean } = {},
): GridSelection {
  const lastRow = Math.max(0, size.rows - 1);
  if (mode.extend && sel) {
    const range = {
      left: Math.min(sel.anchor.col, col),
      right: Math.max(sel.anchor.col, col),
      top: 0,
      bottom: lastRow,
    };
    return { ranges: [...sel.ranges.slice(0, -1), range], anchor: sel.anchor, focus: { row: lastRow, col } };
  }
  const range = { left: col, right: col, top: 0, bottom: lastRow };
  return {
    ranges: mode.additive && sel ? [...sel.ranges, range] : [range],
    anchor: { row: 0, col },
    focus: { row: lastRow, col },
  };
}

export function selectAll(size: GridSize): GridSelection | null {
  if (size.rows === 0 || size.cols === 0) return null;
  const range = { top: 0, left: 0, bottom: size.rows - 1, right: size.cols - 1 };
  return { ranges: [range], anchor: { row: 0, col: 0 }, focus: { row: size.rows - 1, col: size.cols - 1 } };
}

export type MoveKey =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'pageUp'
  | 'pageDown'
  | 'rowStart'
  | 'rowEnd'
  | 'top'
  | 'bottom'
  | 'first'
  | 'last';

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function moved(from: CellPos, key: MoveKey, size: GridSize, page: number): CellPos {
  const lastRow = size.rows - 1;
  const lastCol = size.cols - 1;
  switch (key) {
    case 'up':
      return { row: clamp(from.row - 1, 0, lastRow), col: from.col };
    case 'down':
      return { row: clamp(from.row + 1, 0, lastRow), col: from.col };
    case 'left':
      return { row: from.row, col: clamp(from.col - 1, 0, lastCol) };
    case 'right':
      return { row: from.row, col: clamp(from.col + 1, 0, lastCol) };
    case 'pageUp':
      return { row: clamp(from.row - page, 0, lastRow), col: from.col };
    case 'pageDown':
      return { row: clamp(from.row + page, 0, lastRow), col: from.col };
    case 'rowStart':
      return { row: from.row, col: 0 };
    case 'rowEnd':
      return { row: from.row, col: lastCol };
    case 'top':
      return { row: 0, col: from.col };
    case 'bottom':
      return { row: lastRow, col: from.col };
    case 'first':
      return { row: 0, col: 0 };
    case 'last':
      return { row: lastRow, col: lastCol };
  }
}

/**
 * Keyboard navigation. Without `extend` the active cell moves (selection collapses to it);
 * with `extend` the focus corner moves and the last range follows.
 */
export function moveSelection(
  sel: GridSelection | null,
  key: MoveKey,
  size: GridSize,
  options: { extend?: boolean; page?: number } = {},
): GridSelection | null {
  if (size.rows === 0 || size.cols === 0) return null;
  if (!sel) return selectCell({ row: 0, col: 0 });
  const page = Math.max(1, options.page ?? 20);
  if (options.extend) return extendSelection(sel, moved(sel.focus, key, size, page));
  return selectCell(moved(sel.anchor, key, size, page));
}

/** Keeps a selection valid after the grid shrinks (e.g. a new execution). */
export function clampSelection(sel: GridSelection | null, size: GridSize): GridSelection | null {
  if (!sel || size.rows === 0 || size.cols === 0) return null;
  const lastRow = size.rows - 1;
  const lastCol = size.cols - 1;
  const ranges = sel.ranges
    .filter((r) => r.top <= lastRow && r.left <= lastCol)
    .map((r) => ({ top: r.top, left: r.left, bottom: Math.min(r.bottom, lastRow), right: Math.min(r.right, lastCol) }));
  if (ranges.length === 0) return null;
  const fix = (p: CellPos) => ({ row: clamp(p.row, 0, lastRow), col: clamp(p.col, 0, lastCol) });
  return { ranges, anchor: fix(sel.anchor), focus: fix(sel.focus) };
}

export function isCellSelected(sel: GridSelection | null, row: number, col: number): boolean {
  if (!sel) return false;
  return sel.ranges.some((r) => row >= r.top && row <= r.bottom && col >= r.left && col <= r.right);
}

/**
 * Selected column intervals in one row, merged and encoded as "l-r,l-r" (a primitive so row
 * components can be memoised). '' when the row has no selected cells.
 */
export function rowSelectionKey(sel: GridSelection | null, row: number): string {
  if (!sel) return '';
  return columnSpans(sel, row)
    .map(([l, r]) => `${l}-${r}`)
    .join(',');
}

function columnSpans(sel: GridSelection, row: number): [number, number][] {
  const spans: [number, number][] = [];
  for (const r of sel.ranges) if (row >= r.top && row <= r.bottom) spans.push([r.left, r.right]);
  if (spans.length <= 1) return spans;
  spans.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s[0] <= last[1] + 1) last[1] = Math.max(last[1], s[1]);
    else merged.push([s[0], s[1]]);
  }
  return merged;
}

export function parseRowSelectionKey(key: string): [number, number][] {
  if (!key) return [];
  return key.split(',').map((s) => {
    const [l, r] = s.split('-');
    return [Number(l), Number(r)];
  });
}

export function range(length: number, start = 0): number[] {
  const result = new Array<number>(length);
  for (let i = 0; i < length; i++) result[i] = start + i;
  return result;
}

function indices(ranges: CellRange[], start: 'top' | 'left', end: 'bottom' | 'right'): number[] {
  const sorted = ranges.length === 1 ? ranges : [...ranges].sort((a, b) => a[start] - b[start]);
  const first = sorted[0];
  if (!first) return [];
  const result = range(first[end] - first[start] + 1, first[start]);
  for (let j = 1; j < sorted.length; j++) {
    const span = sorted[j]!;
    const next = Math.max(span[start], result[result.length - 1]! + 1);
    for (let i = next; i <= span[end]; i++) result.push(i);
  }
  return result;
}

/** Rows and columns covered by the selection, ascending and unique — the shape copied as TSV. */
export function selectionShape(sel: GridSelection | null): { rows: number[]; cols: number[] } {
  if (!sel) return { rows: [], cols: [] };
  return { rows: indices(sel.ranges, 'top', 'bottom'), cols: indices(sel.ranges, 'left', 'right') };
}

export function selectedCellCount(sel: GridSelection | null): number {
  if (!sel) return 0;
  if (sel.ranges.length === 1) {
    const r = sel.ranges[0]!;
    return (r.bottom - r.top + 1) * (r.right - r.left + 1);
  }
  // Between range edges every row has the same selected columns, even for overlapping rectangles.
  const edges = [...new Set(sel.ranges.flatMap((r) => [r.top, r.bottom + 1]))].sort((a, b) => a - b);
  let count = 0;
  for (let i = 1; i < edges.length; i++) {
    const top = edges[i - 1]!;
    const height = edges[i]! - top;
    for (const [left, right] of columnSpans(sel, top)) count += height * (right - left + 1);
  }
  return count;
}
