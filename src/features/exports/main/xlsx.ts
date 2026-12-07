/**
 * XLSX writer (ExcelJS streaming WorkbookWriter). Main process only.
 *
 * Type mapping (precision first, never formulas):
 * - int/smallint/tinyint/real/float -> number
 * - bigint/decimal/numeric/money/smallmoney -> number when <= 15 significant digits and no non-zero digit beyond
 *   15 decimal places (Excel formats show at most 15 here), else TEXT (exact digits); decimal/numeric numbers get a
 *   `scale`-place format (capped at 15), money/smallmoney '0.0000' (as SSMS shows them)
 * - bit -> boolean; NULL -> empty cell
 * - date, time, datetime, datetime2, smalldatetime, datetimeoffset -> TEXT exactly as delivered (ISO-like, no timezone
 *   conversion). Excel serial dates cannot represent datetime2(7) or offsets without losing information.
 * - uniqueidentifier/xml/binary ('0x..')/strings -> TEXT. Strings are inline strings, so '=SUM(1)' stays text.
 *   Control characters XML can't carry are written with the OOXML `_xHHHH_` escape (as a rich-text run, where
 *   Excel and ExcelJS decode it), so they survive instead of being dropped.
 * Cells over Excel's 32,767 char limit are truncated (counted in `truncatedCells`).
 * Limits: > 1,048,576 rows (incl. header) or > 16,384 columns is refused with an error (no splitting).
 * Output goes to a temp file next to the destination and is renamed on success.
 */
import ExcelJS from 'exceljs';
import type { CellValue, ColumnInfo } from '@features/query-execution/contracts';
import { chunksOf, openAtomic, throwIfAborted, type ProgressCallback, type RowSource } from './writer-common';

export const XLSX_MAX_ROWS = 1_048_576;
export const XLSX_MAX_COLUMNS = 16_384;
export const XLSX_MAX_CELL_CHARS = 32_767;
const MAX_SHEET_NAME = 31;
const SAMPLE_ROWS = 200;
const MIN_WIDTH = 8;
const MAX_WIDTH = 60;

export interface XlsxSheet {
  name: string;
  columns: ColumnInfo[];
  rows: RowSource;
  /** Informational: the source result was truncated (reported back, nothing is added to the sheet). */
  truncated?: boolean;
}

export interface XlsxResult {
  rowsWritten: number;
  bytes: number;
  sheetNames: string[];
  truncatedSheets: string[];
  truncatedCells: number;
}

const INT_TYPES = new Set(['int', 'smallint', 'tinyint', 'real', 'float']);
const EXACT_TYPES = new Set(['bigint', 'decimal', 'numeric', 'money', 'smallmoney']);

/** Excel stores ~15 significant digits; beyond that numbers silently round. */
function significantDigits(s: string): number {
  const mantissa = s.replace(/^[+-]/, '').split(/[eE]/)[0] ?? '';
  const noLeading = mantissa.replace('.', '').replace(/^0+/, '');
  if (!mantissa.includes('.')) return noLeading.length || 1;
  const [, frac = ''] = mantissa.split('.');
  const trimmedFrac = frac.replace(/0+$/, '');
  const [int = ''] = mantissa.split('.');
  return (int + trimmedFrac).replace(/^0+/, '').length || 1;
}

/** Digits after the decimal point, ignoring trailing zeros (plain notation only). */
function fractionDigits(s: string): number {
  const frac = s.split('.')[1] ?? '';
  return frac.replace(/0+$/, '').length;
}

export function toExcelValue(v: CellValue, sqlType: string): string | number | boolean | null {
  if (v === null || v === undefined) return null;
  const t = sqlType.toLowerCase();
  if (t === 'bit')
    return typeof v === 'boolean' ? v : typeof v === 'number' ? v !== 0 : v === '1' || v.toLowerCase() === 'true';
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v;
  if (INT_TYPES.has(t) || EXACT_TYPES.has(t)) {
    const trimmed = v.trim();
    if (
      /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(trimmed) &&
      significantDigits(trimmed) <= 15 &&
      (/[eE]/.test(trimmed) || fractionDigits(trimmed) <= 15)
    ) {
      const n = Number(trimmed);
      if (Number.isFinite(n)) return n;
    }
  }
  return v;
}

function numFmtFor(col: ColumnInfo): string | undefined {
  const t = col.sqlType.toLowerCase();
  if ((t === 'decimal' || t === 'numeric') && col.scale && col.scale > 0)
    return `0.${'0'.repeat(Math.min(col.scale, 15))}`;
  if (t === 'money' || t === 'smallmoney') return '0.0000';
  return undefined;
}

// eslint-disable-next-line no-control-regex
const XML_INVALID_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex
const XML_INVALID_CHARS_G = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const LITERAL_ESCAPE = /_x[0-9a-fA-F]{4}_/;
const LITERAL_ESCAPE_UNDERSCORE_G = /_(?=x[0-9a-fA-F]{4}_)/g;

/**
 * ExcelJS silently drops characters XML 1.0 can't hold (and DEL). OOXML strings encode them as `_xHHHH_`; a literal
 * `_xHHHH_` in the text gets its underscore escaped (`_x005F_`) so it isn't decoded. Returned as a rich-text run
 * because that is where ExcelJS writes the text verbatim and both Excel and ExcelJS decode the escapes.
 */
export function xlsxText(text: string): string | { richText: Array<{ text: string }> } {
  if (!XML_INVALID_CHARS.test(text) && !LITERAL_ESCAPE.test(text)) return text;
  const escaped = text
    .replace(LITERAL_ESCAPE_UNDERSCORE_G, '_x005F_')
    .replace(XML_INVALID_CHARS_G, (c) => `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`);
  return { richText: [{ text: escaped }] };
}

// eslint-disable-next-line no-control-regex
const INVALID_SHEET_CHARS = /[[\]:*?/\\\u0000-\u001f]/g;

export function sanitizeSheetName(name: string, used: Set<string>): string {
  let base = name
    .replace(INVALID_SHEET_CHARS, '')
    .trim()
    .replace(/^'+|'+$/g, '')
    .trim();
  if (!base) base = 'Sheet';
  base = base.slice(0, MAX_SHEET_NAME).replace(/^'+|'+$/g, '');
  const taken = (n: string) => used.has(n.toLowerCase()) || n.toLowerCase() === 'history';
  let candidate = base;
  for (let i = 2; taken(candidate); i++) {
    const suffix = ` (${i})`;
    candidate = base.slice(0, MAX_SHEET_NAME - suffix.length).replace(/'+$/g, '') + suffix;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function displayLength(v: string | number | boolean | null): number {
  if (v === null) return 0;
  const s = String(v);
  let max = 0;
  for (const line of s.split('\n')) max = Math.max(max, line.length);
  return max;
}

export async function writeXlsx(
  filePath: string,
  sheets: XlsxSheet[],
  onProgress?: ProgressCallback,
  signal?: AbortSignal,
): Promise<XlsxResult> {
  if (sheets.length === 0) throw new Error('Nothing to export: no result sets.');
  for (const s of sheets) {
    if (s.columns.length > XLSX_MAX_COLUMNS) {
      throw new Error(
        `Cannot export to Excel: "${s.name}" has ${s.columns.length} columns; the limit is ${XLSX_MAX_COLUMNS.toLocaleString('en-US')}.`,
      );
    }
    if (Array.isArray(s.rows) && s.rows.length + 1 > XLSX_MAX_ROWS) tooManyRows(s.name);
  }
  throwIfAborted(signal);

  const used = new Set<string>();
  const names = sheets.map((s) => sanitizeSheetName(s.name, used));
  const target = openAtomic(filePath);
  let rowsWritten = 0;
  let truncatedCells = 0;
  try {
    const wb = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: target.stream,
      useStyles: true,
      useSharedStrings: false,
    });
    for (const [si, sheet] of sheets.entries()) {
      const ncols = Math.max(sheet.columns.length, 1);
      const types = sheet.columns.map((c) => c.sqlType);
      const fmts = sheet.columns.map(numFmtFor);
      const ws = wb.addWorksheet(names[si]!, { views: [{ state: 'frozen', ySplit: 1 }] });
      ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ncols } };

      const toRow = (row: CellValue[]): Array<string | number | boolean | null> =>
        sheet.columns.map((_c, i) => {
          const val = toExcelValue(row[i] ?? null, types[i]!);
          if (typeof val === 'string' && val.length > XLSX_MAX_CELL_CHARS) {
            truncatedCells++;
            return val.slice(0, XLSX_MAX_CELL_CHARS);
          }
          return val;
        });
      const emit = (values: Array<string | number | boolean | null>, header = false) => {
        const r = ws.addRow(values.map((v) => (typeof v === 'string' ? xlsxText(v) : v)));
        if (header)
          r.eachCell((c) => {
            c.font = { bold: true };
          });
        else
          fmts.forEach((f, i) => {
            if (f && values[i] !== null) r.getCell(i + 1).numFmt = f;
          });
        r.commit();
      };

      // Column widths must be fixed before the first row is committed, so sample the head first.
      const sample: Array<Array<string | number | boolean | null>> = [];
      const iterator = chunksOf(sheet.rows)[Symbol.asyncIterator]();
      let pending: CellValue[][] = [];
      let pendingIndex = 0;
      let exhausted = false;
      while (sample.length < SAMPLE_ROWS && !exhausted) {
        if (pendingIndex >= pending.length) {
          const next = await iterator.next();
          if (next.done) exhausted = true;
          else {
            pending = next.value;
            pendingIndex = 0;
          }
          continue;
        }
        sample.push(toRow(pending[pendingIndex++]!));
      }
      const widths = sheet.columns.map((c, i) => {
        let w = c.name.length + 2;
        for (const r of sample) w = Math.max(w, displayLength(r[i] ?? null) + 2);
        return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, w));
      });
      ws.columns = widths.map((width) => ({ width }));

      emit(
        sheet.columns.map((c) => c.name),
        true,
      );
      let sheetRows = 0;
      const writeRow = (values: Array<string | number | boolean | null>) => {
        if (sheetRows + 1 >= XLSX_MAX_ROWS) tooManyRows(sheet.name);
        emit(values);
        sheetRows++;
        rowsWritten++;
      };
      for (const r of sample) writeRow(r);
      let tick = 0;
      const drain = async (rows: CellValue[][]) => {
        for (const row of rows) {
          throwIfAborted(signal);
          writeRow(toRow(row));
          if (++tick % 5000 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
        }
      };
      await drain(pending.slice(pendingIndex));
      while (!exhausted) {
        const next = await iterator.next();
        if (next.done) break;
        await drain(next.value);
        onProgress?.({ rowsWritten, sheetIndex: si });
      }
      onProgress?.({ rowsWritten, sheetIndex: si });
      ws.commit();
    }
    throwIfAborted(signal);
    await wb.commit();
    await target.finish();
    const bytes = target.stream.bytesWritten;
    await target.commit();
    return {
      rowsWritten,
      bytes,
      sheetNames: names,
      truncatedSheets: sheets.flatMap((s, i) => (s.truncated ? [names[i]!] : [])),
      truncatedCells,
    };
  } catch (err) {
    await target.discard();
    throw err;
  }
}

function tooManyRows(sheetName: string): never {
  throw new Error(
    `Cannot export to Excel: "${sheetName}" has more than ${(XLSX_MAX_ROWS - 1).toLocaleString('en-US')} data rows. ` +
      `Excel worksheets are limited to ${XLSX_MAX_ROWS.toLocaleString('en-US')} rows including the header. Export to CSV instead.`,
  );
}
