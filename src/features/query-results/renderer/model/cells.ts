/**
 * Column kinds and per-cell text for display and clipboard. Pure, no React.
 *
 * Decisions (see README):
 * - NULL is rendered as a distinct muted italic "NULL"; the string 'NULL' renders as normal text.
 * - NULL is COPIED as the text NULL (SSMS-compatible), bit as 1/0, numbers/decimals as delivered.
 * - In-cell display is single-line: CR/LF/CRLF become a muted '↵' glyph and TAB a muted '⇥' glyph;
 *   the full value (with real line breaks) is in the value inspector and on the clipboard.
 */
import type { CellValue, ColumnInfo } from '@features/query-execution/contracts';

export type ColumnKind = 'number' | 'bit' | 'binary' | 'date' | 'guid' | 'xml' | 'text' | 'other';

export type ResultColumn = ColumnInfo;

const KIND_BY_TYPE: Record<string, ColumnKind> = {
  tinyint: 'number',
  smallint: 'number',
  int: 'number',
  bigint: 'number',
  decimal: 'number',
  numeric: 'number',
  money: 'number',
  smallmoney: 'number',
  float: 'number',
  real: 'number',
  bit: 'bit',
  binary: 'binary',
  varbinary: 'binary',
  image: 'binary',
  timestamp: 'binary',
  rowversion: 'binary',
  date: 'date',
  time: 'date',
  datetime: 'date',
  datetime2: 'date',
  datetimeoffset: 'date',
  smalldatetime: 'date',
  uniqueidentifier: 'guid',
  xml: 'xml',
  char: 'text',
  varchar: 'text',
  nchar: 'text',
  nvarchar: 'text',
  text: 'text',
  ntext: 'text',
  sysname: 'text',
};

/**
 * Normalises SQL Server / tedious type names: 'decimal(38,10)' → 'decimal', 'IntN' → 'int',
 * 'DateTime2N' → 'datetime2', 'UniqueIdentifier' → 'uniqueidentifier'.
 */
export function baseSqlType(sqlType: string): string {
  const t = sqlType.trim().toLowerCase().replace(/\(.*$/, '').trim();
  if (KIND_BY_TYPE[t]) return t;
  if (t.endsWith('n') && KIND_BY_TYPE[t.slice(0, -1)]) return t.slice(0, -1);
  return t;
}

export function columnKind(col: Pick<ColumnInfo, 'sqlType'>): ColumnKind {
  return KIND_BY_TYPE[baseSqlType(col.sqlType)] ?? 'other';
}

/** Right-aligned, tabular figures. sql_variant etc. fall back to the value's JS type. */
export function isNumericCell(kind: ColumnKind, value: CellValue): boolean {
  return kind === 'number' || kind === 'bit' || (kind === 'other' && typeof value === 'number');
}

/** SSMS-style header text: empty names become "(No column name)". */
export function headerLabel(col: Pick<ColumnInfo, 'name'>): { text: string; unnamed: boolean } {
  return col.name === '' ? { text: '(No column name)', unnamed: true } : { text: col.name, unnamed: false };
}

/** Text used for clipboard, search and width estimation (without NULL). */
export function cellText(value: Exclude<CellValue, null>): string {
  if (typeof value === 'boolean') return value ? '1' : '0';
  return typeof value === 'number' ? String(value) : value;
}

/** Clipboard text. NULL → "NULL" like SSMS. */
export function cellClipboardText(value: CellValue): string {
  return value === null ? 'NULL' : cellText(value);
}

/** Longest text rendered inside a grid cell; the inspector shows the full value. */
export const MAX_CELL_DISPLAY_CHARS = 400;

export interface DisplaySegment {
  text: string;
  /** A substituted control character (rendered muted). */
  glyph?: boolean;
}

const CONTROL_RE = /\r\n|\r|\n|\t/g;

/**
 * Splits a value into single-line display segments. `segments` is null when the text needs no
 * glyphs (fast path: render the string). Long values are cut at MAX_CELL_DISPLAY_CHARS + '…'.
 */
export function displaySegments(text: string): { segments: DisplaySegment[] | null; text: string } {
  const shown = text.length > MAX_CELL_DISPLAY_CHARS ? `${text.slice(0, MAX_CELL_DISPLAY_CHARS)}…` : text;
  CONTROL_RE.lastIndex = 0;
  if (!CONTROL_RE.test(shown)) return { segments: null, text: shown };
  const segments: DisplaySegment[] = [];
  let last = 0;
  CONTROL_RE.lastIndex = 0;
  for (let m = CONTROL_RE.exec(shown); m; m = CONTROL_RE.exec(shown)) {
    if (m.index > last) segments.push({ text: shown.slice(last, m.index) });
    segments.push({ text: m[0] === '\t' ? '⇥' : '↵', glyph: true });
    last = m.index + m[0].length;
  }
  if (last < shown.length) segments.push({ text: shown.slice(last) });
  return { segments, text: shown };
}
