/**
 * Find within LOADED results (local; never queries the server). Case-insensitive substring match
 * on cell text in display order. NULL cells never match. Runs in slices so 1M+ cells stay responsive.
 */
import type { CellValue } from '@features/query-execution/contracts';
import { cellText } from './cells';

export const MAX_MATCHES = 1_000_000;

export interface SearchMatches {
  /** Flattened (displayRow, col) pairs. */
  rows: Uint32Array;
  cols: Uint32Array;
  count: number;
  /** True when MAX_MATCHES was reached. */
  capped: boolean;
}

export const NO_MATCHES: SearchMatches = {
  rows: new Uint32Array(0),
  cols: new Uint32Array(0),
  count: 0,
  capped: false,
};

export function normalizeQuery(query: string): string {
  return query.toLocaleLowerCase();
}

export function cellMatches(value: CellValue, normalizedQuery: string): boolean {
  if (value === null || normalizedQuery === '') return false;
  return cellText(value).toLocaleLowerCase().includes(normalizedQuery);
}

export interface SearchRequest {
  rowAt: (displayRow: number) => readonly CellValue[];
  rowCount: number;
  colCount: number;
  query: string;
}

export async function findMatches(
  req: SearchRequest,
  options: {
    chunkCells?: number;
    signal?: AbortSignal;
    yieldFn?: () => Promise<void>;
    /** Completed prefix of this same query and display order. Only append beyond its published count. */
    previous?: { rows: number; matches: SearchMatches };
  } = {},
): Promise<SearchMatches> {
  const q = normalizeQuery(req.query);
  if (!q || req.rowCount === 0 || req.colCount === 0) return NO_MATCHES;
  const previous = options.previous;
  if (previous?.matches.capped || previous?.rows === req.rowCount) return previous.matches;
  const chunkRows = Math.max(1, Math.floor((options.chunkCells ?? 100_000) / req.colCount));
  const yieldFn = options.yieldFn ?? (() => new Promise<void>((r) => setTimeout(r, 0)));
  let rows = previous?.matches.rows.length ? previous.matches.rows : new Uint32Array(1024);
  let cols = previous?.matches.cols.length ? previous.matches.cols : new Uint32Array(1024);
  let count = previous?.matches.count ?? 0;
  for (let start = previous?.rows ?? 0; start < req.rowCount; start += chunkRows) {
    if (options.signal?.aborted) throw new DOMException('Search cancelled', 'AbortError');
    const end = Math.min(req.rowCount, start + chunkRows);
    for (let r = start; r < end; r++) {
      const row = req.rowAt(r);
      for (let c = 0; c < req.colCount; c++) {
        if (!cellMatches(row[c] ?? null, q)) continue;
        if (count === rows.length) {
          const grow = Math.min(MAX_MATCHES, rows.length * 2);
          const nr = new Uint32Array(grow);
          const nc = new Uint32Array(grow);
          nr.set(rows);
          nc.set(cols);
          rows = nr;
          cols = nc;
        }
        rows[count] = r;
        cols[count] = c;
        count++;
        if (count >= MAX_MATCHES) return { rows, cols, count, capped: true };
      }
    }
    if (end < req.rowCount) await yieldFn();
  }
  return { rows, cols, count, capped: false };
}

/** Index of the first match at or after `pos` (wrapping), for "next" from the active cell. */
export function matchIndexFrom(m: SearchMatches, row: number, col: number): number {
  if (m.count === 0) return -1;
  let lo = 0;
  let hi = m.count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const r = m.rows[mid]!;
    const before = r < row || (r === row && m.cols[mid]! < col);
    if (before) lo = mid + 1;
    else hi = mid;
  }
  return lo === m.count ? 0 : lo;
}
