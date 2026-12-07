/**
 * Column width estimation from the SQL type, the header and a sample of values.
 * Initial widths are clamped to [MIN_COLUMN_WIDTH, MAX_INITIAL_COLUMN_WIDTH]; users may drag wider.
 */
import type { CellValue, ColumnInfo } from '@features/query-execution/contracts';
import { baseSqlType, cellText, headerLabel } from './cells';

export const MIN_COLUMN_WIDTH = 48;
export const MAX_INITIAL_COLUMN_WIDTH = 480;
export const MAX_COLUMN_WIDTH = 2000;
export const WIDTH_SAMPLE_ROWS = 200;

/** Horizontal cell padding (8px each side), the 1px divider and a few px against sub-pixel ellipsis. */
const CELL_PADDING = 22;
/** Room for the header's sort button / warning icon. */
const HEADER_EXTRA = 22;

/** Typical rendered character counts when there is no sample (zero rows or all NULL). */
const TYPE_CHARS: Record<string, number> = {
  bit: 1,
  tinyint: 3,
  smallint: 6,
  int: 10,
  bigint: 19,
  real: 12,
  float: 18,
  money: 16,
  smallmoney: 12,
  date: 10,
  time: 16,
  smalldatetime: 19,
  datetime: 23,
  datetime2: 27,
  datetimeoffset: 34,
  uniqueidentifier: 36,
};

export interface TextMeasure {
  /** Width of `n` monospace cell characters. */
  mono: (chars: number) => number;
  /** Width of header text in the UI font. */
  header: (text: string) => number;
}

/** Deterministic fallback (no canvas): 12px SF Mono ≈ 7.2px/char, 12px SF Pro ≈ 6.6px/char. */
export const APPROX_MEASURE: TextMeasure = {
  mono: (chars) => chars * 7.2,
  header: (text) => text.length * 6.6,
};

function typeChars(col: ColumnInfo): number {
  const base = baseSqlType(col.sqlType);
  if (TYPE_CHARS[base] !== undefined) return TYPE_CHARS[base];
  if ((base === 'decimal' || base === 'numeric') && col.precision !== undefined) return col.precision + 2;
  if (col.length !== undefined && col.length > 0 && col.length < 0x7fffffff) return Math.min(col.length, 40);
  return 12;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(v)));

/** Longest display length among the sampled values (NULL counts as 4 chars) and non-NULL count. */
export function sampleChars(values: Iterable<CellValue>): { longest: number; nonNull: number } {
  let longest = 0;
  let nonNull = 0;
  for (const v of values) {
    if (v !== null) nonNull++;
    const len = v === null ? 4 : Math.min(cellText(v).length, 200);
    if (len > longest) longest = len;
  }
  return { longest, nonNull };
}

/** max(header, values) where values fall back to the type's typical width when nothing non-NULL was sampled. */
export function estimateColumnWidth(
  col: ColumnInfo,
  sample: Iterable<CellValue>,
  measure: TextMeasure = APPROX_MEASURE,
): number {
  const headerWidth = measure.header(headerLabel(col).text) + CELL_PADDING + HEADER_EXTRA;
  const { longest, nonNull } = sampleChars(sample);
  // One spare character: later rows are often a digit longer than the sampled ones (Name 999 → Name 1000).
  const chars = nonNull > 0 ? longest + 1 : Math.max(longest, typeChars(col));
  const valueWidth = measure.mono(chars) + CELL_PADDING;
  return clamp(Math.max(headerWidth, valueWidth), MIN_COLUMN_WIDTH, MAX_INITIAL_COLUMN_WIDTH);
}

/** Column values of `rows[start..start+limit)` for sampling. */
export function* columnSample(
  rows: readonly (readonly CellValue[])[],
  col: number,
  start = 0,
  limit = WIDTH_SAMPLE_ROWS,
): Generator<CellValue> {
  const end = Math.min(rows.length, start + limit);
  for (let i = Math.max(0, start); i < end; i++) yield rows[i]![col] ?? null;
}
