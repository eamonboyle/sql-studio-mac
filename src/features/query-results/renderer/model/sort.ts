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

function isNumericColumn(
  rows: readonly (readonly CellValue[])[],
  count: number,
  col: number,
  kind: ColumnKind,
): boolean {
  if (kind === 'number' || kind === 'bit') return true;
  if (kind !== 'text' && kind !== 'other') return false;
  let seen = false;
  for (let i = 0; i < count; i++) {
    const v = rows[i]![col] ?? null;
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
  const perm = new Uint32Array(n);
  for (let i = 0; i < n; i++) perm[i] = i;
  const dir = sort.dir === 'asc' ? 1 : -1;
  const col = sort.col;
  const value = (i: number): CellValue => rows[i]![col] ?? null;

  if (isNumericColumn(rows, n, col, kind)) {
    const keys = new Float64Array(n);
    const nulls = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const v = value(i);
      if (v === null) nulls[i] = 1;
      else keys[i] = Number(v);
    }
    perm.sort((a, b) => {
      const na = nulls[a]!;
      const nb = nulls[b]!;
      let cmp: number;
      if (na || nb) cmp = na - nb === 0 ? 0 : na ? -1 : 1;
      else {
        const ka = keys[a]!;
        const kb = keys[b]!;
        cmp = ka < kb ? -1 : ka > kb ? 1 : 0;
        if (cmp === 0) {
          const va = value(a);
          const vb = value(b);
          // Equal as doubles: decide exactly (e.g. 12345678901234567890.1 vs ...0.2).
          if (typeof va === 'string' && typeof vb === 'string') cmp = compareDecimalStrings(va, vb);
        }
      }
      return dir * cmp || a - b;
    });
    return perm;
  }

  const instants = kind === 'date' ? instantKeys(rows, n, col) : null;
  const keys: (string | null)[] = instants ?? new Array<string | null>(n);
  if (!instants) {
    for (let i = 0; i < n; i++) {
      const v = value(i);
      keys[i] = v === null ? null : cellText(v);
    }
  }
  const compare = instants ? (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0) : collator.compare;
  perm.sort((a, b) => {
    const ka = keys[a] ?? null;
    const kb = keys[b] ?? null;
    let cmp: number;
    if (ka === null || kb === null) cmp = ka === kb ? 0 : ka === null ? -1 : 1;
    else cmp = compare(ka, kb);
    return dir * cmp || a - b;
  });
  return perm;
}

const DATETIMEOFFSET_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,7}))? ([+-])(\d{2}):(\d{2})$/;

/**
 * datetimeoffset values ('YYYY-MM-DD HH:MM:SS.fffffff ±hh:mm') as sortable UTC keys, so they order by instant
 * like SQL Server; null when any value isn't one (other date/time types already sort correctly as text).
 */
function instantKeys(rows: readonly (readonly CellValue[])[], n: number, col: number): (string | null)[] | null {
  const keys: (string | null)[] = new Array<string | null>(n);
  let seen = false;
  for (let i = 0; i < n; i++) {
    const v = rows[i]![col] ?? null;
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
