/**
 * Local sorting of LOADED rows. Produces an index permutation (display row → stored row); the
 * stored rows array is never copied or reordered. NULLs sort first ascending / last descending
 * (SQL Server semantics). Numeric columns and all-numeric string columns compare numerically,
 * decimal strings exactly. Ties keep the original order.
 */
import type { CellValue } from '@features/query-execution/contracts';
import { cellText, type ColumnKind } from './cells';
import { compareDecimalStrings, isDecimalString } from './decimal';

export type SortDirection = 'asc' | 'desc';

export interface SortState {
  /** Column index (ordinal position in the result set). */
  col: number;
  dir: SortDirection;
}

/** Header cycle: none → asc → desc → none. */
export function nextSort(current: SortState | null, col: number): SortState | null {
  if (!current || current.col !== col) return { col, dir: 'asc' };
  return current.dir === 'asc' ? { col, dir: 'desc' } : null;
}

const collator = new Intl.Collator(undefined, { sensitivity: 'accent' });

type ValueAt = (index: number) => CellValue;

function isNumericColumn(value: ValueAt, count: number, kind: ColumnKind): boolean {
  if (kind === 'number' || kind === 'bit') return true;
  if (kind !== 'text' && kind !== 'other') return false;
  let seen = false;
  for (let i = 0; i < count; i++) {
    const v = value(i);
    if (v === null) continue;
    if (typeof v === 'number' || typeof v === 'boolean') seen = true;
    else if (isDecimalString(v)) seen = true;
    else return false;
  }
  return seen;
}

/** Sorts the first `count` rows by column `col`. O(n log n); call on explicit request only. */
export function sortPermutation(
  rows: readonly (readonly CellValue[])[],
  count: number,
  sort: SortState,
  kind: ColumnKind,
): Uint32Array {
  const n = Math.min(count, rows.length);
  const compare = columnComparator((i) => rows[i]![sort.col] ?? null, n, kind);
  return indices(n).sort(sort.dir === 'asc' ? compare : (a, b) => compare(b, a));
}

function indices(n: number): Uint32Array<ArrayBuffer> {
  const result = new Uint32Array(n);
  for (let i = 0; i < n; i++) result[i] = i;
  return result;
}

/** The worker prepares both header directions with one stable sort. Reverse runs, not ties. */
export function sortBothDirections(values: readonly CellValue[], kind: ColumnKind) {
  const compare = columnComparator((i) => values[i]!, values.length, kind);
  const asc = indices(values.length).sort(compare);
  const desc = new Uint32Array(values.length);
  let start = 0;
  while (start < asc.length) {
    let end = start + 1;
    while (end < asc.length && compare(asc[start]!, asc[end]!) === 0) end++;
    for (let i = start; i < end; i++) desc[asc.length - end + i - start] = asc[i]!;
    start = end;
  }
  return { asc, desc };
}

function columnComparator(value: ValueAt, n: number, kind: ColumnKind): (a: number, b: number) => number {
  if (isNumericColumn(value, n, kind)) {
    const keys = new Float64Array(n);
    const nulls = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const v = value(i);
      if (v === null) nulls[i] = 1;
      else keys[i] = Number(v);
    }
    return (a, b) => {
      if (nulls[a] || nulls[b]) return nulls[b]! - nulls[a]!;
      const ka = keys[a]!;
      const kb = keys[b]!;
      if (ka < kb) return -1;
      if (ka > kb) return 1;

      // Equal as doubles: compare canonical SQL digits directly at the same width and scale.
      const va = value(a);
      const vb = value(b);
      if (va === vb || typeof va !== 'string' || typeof vb !== 'string') return 0;
      if (kind === 'number' && ka !== 0 && va.length === vb.length && va.indexOf('.') === vb.indexOf('.')) {
        return (va < vb ? -1 : 1) * (ka < 0 ? -1 : 1);
      }
      return compareDecimalStrings(va, vb);
    };
  }

  const instants = kind === 'date' ? instantKeys(value, n) : null;
  const keys: (string | null)[] = instants ?? new Array<string | null>(n);
  if (!instants) {
    for (let i = 0; i < n; i++) {
      const v = value(i);
      keys[i] = v === null ? null : cellText(v);
    }
  }
  const compare = instants ? (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0) : collator.compare;
  return (a, b) => {
    const ka = keys[a] ?? null;
    const kb = keys[b] ?? null;
    if (ka === null || kb === null) return ka === kb ? 0 : ka === null ? -1 : 1;
    return compare(ka, kb);
  };
}

const DATETIMEOFFSET_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,7}))? ([+-])(\d{2}):(\d{2})$/;

/**
 * datetimeoffset values ('YYYY-MM-DD HH:MM:SS.fffffff ±hh:mm') as sortable UTC keys, so they order by instant
 * like SQL Server; null when any value isn't one (other date/time types already sort correctly as text).
 */
function instantKeys(value: ValueAt, n: number): (string | null)[] | null {
  const keys: (string | null)[] = new Array<string | null>(n);
  let seen = false;
  for (let i = 0; i < n; i++) {
    const v = value(i);
    if (v === null) {
      keys[i] = null;
      continue;
    }
    const m = typeof v === 'string' ? DATETIMEOFFSET_RE.exec(v) : null;
    if (!m) return null;
    const [, y, mo, d, h, mi, sec, frac = '', sign, oh, om] = m;
    const offsetMinutes = (sign === '-' ? -1 : 1) * (Number(oh) * 60 + Number(om));
    const date = new Date(0);
    date.setUTCFullYear(Number(y), Number(mo) - 1, Number(d));
    date.setUTCHours(Number(h), Number(mi) - offsetMinutes, Number(sec), 0);
    // toISOString keeps 4-digit years for 0001-9999 and the offset is whole minutes: the fraction carries over.
    keys[i] = `${date.toISOString().slice(0, 19)}.${frac.padEnd(7, '0')}`;
    seen = true;
  }
  return seen ? keys : null;
}
