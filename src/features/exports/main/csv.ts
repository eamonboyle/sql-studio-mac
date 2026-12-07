/**
 * CSV writer (RFC 4180 + OWASP formula-injection mitigation). Main process only.
 *
 * Numeric columns: values are written verbatim (decimals arrive as strings; "-1.5" must not be mangled), so
 * formula protection only applies to NON-numeric column types. In text columns a string starting with
 * = + - @ TAB or CR gets a leading apostrophe. Booleans are written as 1/0 (like SSMS), NULL as `nullAs`.
 * Output goes to a temp file next to the destination and is renamed on success; abort/failure removes it.
 */
import type { CellValue, ColumnInfo } from '@features/query-execution/contracts';
import {
  chunksOf,
  openAtomic,
  throwIfAborted,
  writeChunk,
  type ProgressCallback,
  type RowSource,
} from './writer-common';

export interface CsvOptions {
  delimiter: ',' | ';' | '\t' | '|';
  includeHeaders: boolean;
  bom: boolean;
  /** Text for NULL. Default ''. */
  nullAs?: string;
  /** Default '\r\n' (RFC 4180). */
  lineEnding?: '\r\n' | '\n';
  /** Default true. */
  formulaProtection?: boolean;
}

export interface CsvInput {
  columns: ColumnInfo[];
  rows: RowSource;
}

export interface WriteResult {
  rowsWritten: number;
  bytes: number;
}

export const NUMERIC_SQL_TYPES: ReadonlySet<string> = new Set([
  'int',
  'bigint',
  'smallint',
  'tinyint',
  'decimal',
  'numeric',
  'money',
  'smallmoney',
  'float',
  'real',
  'bit',
]);

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

export function isNumericType(sqlType: string): boolean {
  return NUMERIC_SQL_TYPES.has(sqlType.toLowerCase());
}

function escapeField(text: string, delimiter: string): string {
  if (text.includes('"') || text.includes(delimiter) || text.includes('\n') || text.includes('\r')) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

const FLUSH_BYTES = 64 * 1024;

export async function writeCsv(
  filePath: string,
  input: CsvInput,
  options: CsvOptions,
  onProgress?: ProgressCallback,
  signal?: AbortSignal,
): Promise<WriteResult> {
  const { delimiter, includeHeaders, bom } = options;
  const nullAs = options.nullAs ?? '';
  const eol = options.lineEnding ?? '\r\n';
  const protect = options.formulaProtection ?? true;
  const numeric = input.columns.map((c) => isNumericType(c.sqlType));

  const cell = (v: CellValue, col: number): string => {
    if (v === null || v === undefined) return escapeField(nullAs, delimiter);
    if (typeof v === 'boolean') return v ? '1' : '0';
    if (typeof v === 'number') return String(v);
    const text = protect && !numeric[col] && FORMULA_PREFIX.test(v) ? `'${v}` : v;
    return escapeField(text, delimiter);
  };

  throwIfAborted(signal);
  const target = openAtomic(filePath);
  let bytes = 0;
  let rowsWritten = 0;
  try {
    if (bom) bytes += await writeChunk(target.stream, '\uFEFF');
    if (includeHeaders) {
      const header = input.columns.map((c) => escapeField(protect ? protectHeader(c.name) : c.name, delimiter));
      bytes += await writeChunk(target.stream, header.join(delimiter) + eol);
    }
    const width = input.columns.length;
    let buffer = '';
    for await (const chunk of chunksOf(input.rows)) {
      for (const row of chunk) {
        throwIfAborted(signal);
        const fields: string[] = new Array<string>(width);
        for (let i = 0; i < width; i++) fields[i] = cell(row[i] ?? null, i);
        buffer += fields.join(delimiter) + eol;
        rowsWritten++;
        if (buffer.length >= FLUSH_BYTES) {
          bytes += await writeChunk(target.stream, buffer);
          buffer = '';
        }
      }
      if (buffer) {
        bytes += await writeChunk(target.stream, buffer);
        buffer = '';
      }
      onProgress?.({ rowsWritten });
    }
    throwIfAborted(signal);
    await target.finish();
    await target.commit();
    return { rowsWritten, bytes };
  } catch (err) {
    await target.discard();
    throw err;
  }
}

/** Header cells are text: neutralise formulas the same way as text cells. */
function protectHeader(name: string): string {
  return FORMULA_PREFIX.test(name) ? `'${name}` : name;
}
