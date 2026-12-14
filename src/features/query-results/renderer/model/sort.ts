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
type Comparator = (a: number, b: number) => number;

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

function columnComparator(value: ValueAt, n: number, kind: ColumnKind): Comparator {
  if (kind === 'number' || kind === 'date') {
    let first: CellValue = null;
    for (let i = 0; i < n && first === null; i++) first = value(i);
    if (typeof first === 'string') {
      const compare = kind === 'number' ? fixedScaleComparator(value, n) : instantComparator(value, n);
      if (compare) return compare;
    }
  }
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

      // Numeric text and mixed scales can still tie as doubles.
      const va = value(a);
      const vb = value(b);
      if (va === vb || typeof va !== 'string' || typeof vb !== 'string') return 0;
      return compareDecimalStrings(va, vb);
    };
  }

  const keys = new Array<string | null>(n);
  for (let i = 0; i < n; i++) {
    const v = value(i);
    keys[i] = v === null ? null : cellText(v);
  }
  const compare = collator.compare;
  return (a, b) => {
    const ka = keys[a] ?? null;
    const kb = keys[b] ?? null;
    if (ka === null || kb === null) return ka === kb ? 0 : ka === null ? -1 : 1;
    return compare(ka, kb);
  };
}

// A fixed-scale SQL decimal is a signed integer once the point is removed. Three exact
// 13-digit parts cover all 38 digits plus the leading zero of decimal(38,38).
function fixedScaleComparator(value: ValueAt, n: number): Comparator | null {
  const high = new Float64Array(n);
  const middle = new Float64Array(n);
  const low = new Float64Array(n);
  let scale: number | undefined;
  for (let i = 0; i < n; i++) {
    const v = value(i);
    if (v === null) {
      high[i] = Number.MIN_SAFE_INTEGER;
      continue;
    }
    if (typeof v !== 'string') return null;
    const start = v[0] === '-' ? 1 : 0;
    const sign = start ? -1 : 1;
    const point = v.indexOf('.');
    const places = point < 0 ? 0 : v.length - point - 1;
    scale ??= places;
    let remaining = v.length - start - Number(point >= 0);
    if (places !== scale || remaining < 1 || remaining > 39) return null;
    let part = 0;
    for (let j = start; j < v.length; j++) {
      if (j === point) continue;
      const digit = v.charCodeAt(j) - 48;
      if (digit < 0 || digit > 9) return null;
      part = part * 10 + digit;
      remaining--;
      if (remaining === 26) {
        high[i] = sign * part;
        part = 0;
      } else if (remaining === 13) {
        middle[i] = sign * part;
        part = 0;
      }
    }
    low[i] = sign * part;
  }
  return (a, b) => high[a]! - high[b]! || middle[a]! - middle[b]! || low[a]! - low[b]!;
}

const DATETIMEOFFSET_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,7})? [+-]\d{2}:\d{2}$/;

function digits(text: string, start: number, end: number): number {
  let result = 0;
  for (let i = start; i < end; i++) result = result * 10 + text.charCodeAt(i) - 48;
  return result;
}

// Keep the fractional ticks separate: 100 ns ticks since year 1 exceed Number.MAX_SAFE_INTEGER.
function instantComparator(value: ValueAt, n: number): Comparator | null {
  const whole = new Float64Array(n);
  const ticks = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const v = value(i);
    if (v === null) {
      whole[i] = Number.MIN_SAFE_INTEGER;
      continue;
    }
    if (typeof v !== 'string' || !DATETIMEOFFSET_RE.test(v)) return null;
    const zone = v.length - 6;
    const offset = (v[zone] === '-' ? -1 : 1) * (digits(v, zone + 1, zone + 3) * 60 + digits(v, zone + 4, v.length));
    // Shift every key by one Gregorian cycle: Date.UTC otherwise maps years 1–99 to 1901–1999.
    whole[i] = Date.UTC(
      digits(v, 0, 4) + 400,
      digits(v, 5, 7) - 1,
      digits(v, 8, 10),
      digits(v, 11, 13),
      digits(v, 14, 16) - offset,
      digits(v, 17, 19),
    );
    if (v[19] === '.') {
      const fractionEnd = zone - 1;
      ticks[i] = digits(v, 20, fractionEnd) * 10 ** (7 - (fractionEnd - 20));
    }
  }
  return (a, b) => whole[a]! - whole[b]! || ticks[a]! - ticks[b]!;
}
