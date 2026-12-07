/**
 * Excel-compatible TSV for the clipboard. A field is wrapped in double quotes (inner quotes
 * doubled) when it contains a tab, CR, LF or a double quote; rows are joined with '\n' (no
 * trailing newline, so a single copied cell pastes cleanly into text fields).
 * NULL → "NULL" (SSMS-compatible), bit → 1/0, numbers/decimals exactly as delivered.
 */
import type { CellValue, ColumnInfo } from '@features/query-execution/contracts';
import { cellClipboardText } from './cells';

const NEEDS_QUOTES = /[\t\r\n"]/;

export function escapeTsvField(text: string): string {
  return NEEDS_QUOTES.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export interface TsvRequest {
  columns: readonly ColumnInfo[];
  /** Returns the stored row for a display row. */
  rowAt: (displayRow: number) => readonly CellValue[];
  /** Display rows, in output order. */
  rows: ArrayLike<number>;
  /** Column indexes, in output order. */
  cols: readonly number[];
  headers?: boolean;
  /** Cells outside the selection inside the rows × cols box are emitted empty. */
  isIncluded?: (displayRow: number, col: number) => boolean;
}

function headerLine(req: TsvRequest): string {
  return req.cols.map((c) => escapeTsvField(req.columns[c]?.name ?? '')).join('\t');
}

function rowLine(req: TsvRequest, displayRow: number): string {
  const row = req.rowAt(displayRow);
  let line = '';
  for (let j = 0; j < req.cols.length; j++) {
    const c = req.cols[j]!;
    if (j > 0) line += '\t';
    if (req.isIncluded && !req.isIncluded(displayRow, c)) continue;
    line += escapeTsvField(cellClipboardText(row[c] ?? null));
  }
  return line;
}

export function buildTsv(req: TsvRequest): string {
  const parts: string[] = [];
  if (req.headers) parts.push(headerLine(req));
  for (let i = 0; i < req.rows.length; i++) parts.push(rowLine(req, req.rows[i]!));
  return parts.join('\n');
}

export interface AsyncTsvOptions {
  /** Cells per slice before yielding to the event loop. */
  chunkCells?: number;
  signal?: AbortSignal;
  onProgress?: (doneRows: number, totalRows: number) => void;
  /** Injected for tests; defaults to a macrotask so input and paint can run. */
  yieldFn?: () => Promise<void>;
}

const macrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Same output as buildTsv, built in slices so 100k+ row copies never block the UI. */
export async function buildTsvAsync(req: TsvRequest, options: AsyncTsvOptions = {}): Promise<string> {
  const chunkRows = Math.max(1, Math.floor((options.chunkCells ?? 50_000) / Math.max(1, req.cols.length)));
  const yieldFn = options.yieldFn ?? macrotask;
  const chunks: string[] = [];
  if (req.headers) chunks.push(headerLine(req));
  const total = req.rows.length;
  for (let start = 0; start < total; start += chunkRows) {
    if (options.signal?.aborted) throw new DOMException('Copy cancelled', 'AbortError');
    const end = Math.min(total, start + chunkRows);
    const lines: string[] = [];
    for (let i = start; i < end; i++) lines.push(rowLine(req, req.rows[i]!));
    chunks.push(lines.join('\n'));
    options.onProgress?.(end, total);
    if (end < total) await yieldFn();
  }
  return chunks.join('\n');
}
