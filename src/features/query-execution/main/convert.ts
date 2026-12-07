/**
 * tedious column metadata -> ColumnInfo, and tedious values -> CellValue. Pure (no I/O).
 *
 * Verified against tedious 20.4.3 (patched, see ADR 0009) + SQL Server 2025. Query connections set
 * the patch's `exactValues` option, so:
 * - decimal/numeric/money/smallmoney arrive as exact decimal strings ('1.5000', '922337203685477.5807')
 *   and pass through unchanged; datetimeoffset arrives as 'YYYY-MM-DD HH:MM:SS.fffffff +hh:mm' with
 *   the stored offset. The double/Date fallbacks below only run if the patch is not applied: doubles
 *   are recovered exactly below 10^15 unscaled, larger ones are approximate (lossy callback).
 * - bigint arrives as a string; uniqueidentifier as an upper-case string.
 * - date/time/datetime2 arrive as Dates whose UTC fields hold the wall-clock value (useUTC: true) with
 *   sub-millisecond digits in `nanosecondsDelta` (exact: tedious keeps the 100 ns remainder).
 */
import type { CellValue, ColumnInfo } from '../contracts';

/** Subset of tedious' ColumnMetadata that we read. */
export interface TediousColumnMetadata {
  colName: string;
  type: { name: string };
  dataLength?: number;
  precision?: number;
  scale?: number;
  flags?: number;
  userType?: number;
  udtInfo?: { typeName?: string } | undefined;
}

/** Display caps per cell (the full value is never silently dropped: the text says it was cut). */
export const MAX_TEXT_CHARS = 4 * 1024 * 1024;
export const MAX_BINARY_BYTES = 2 * 1024 * 1024;

/** Unscaled integers below this are exactly recoverable from a double (error < 0.5 ulp of the integer). */
const EXACT_UNSCALED_LIMIT = 1e15;
const NULLABLE_FLAG = 0x01;
const TIMESTAMP_USER_TYPE = 80;
/** tedious reports (n)varchar(max)/varbinary(max) with dataLength 0xFFFF. */
const MAX_LENGTH = 0xffff;

function intNName(len: number | undefined): string {
  switch (len) {
    case 1:
      return 'tinyint';
    case 2:
      return 'smallint';
    case 8:
      return 'bigint';
    default:
      return 'int';
  }
}

/** Lower-case SQL Server type name for a tedious column. */
export function sqlTypeName(meta: TediousColumnMetadata): string {
  const name = meta.type.name;
  switch (name) {
    case 'IntN':
      return intNName(meta.dataLength);
    case 'FloatN':
      return meta.dataLength === 4 ? 'real' : 'float';
    case 'MoneyN':
      return meta.dataLength === 4 ? 'smallmoney' : 'money';
    case 'DateTimeN':
      return meta.dataLength === 4 ? 'smalldatetime' : 'datetime';
    case 'BitN':
      return 'bit';
    case 'DecimalN':
      return 'decimal';
    case 'NumericN':
      return 'numeric';
    case 'Variant':
      return 'sql_variant';
    case 'UDT':
      return meta.udtInfo?.typeName?.toLowerCase() ?? 'udt';
    case 'Binary':
      return meta.userType === TIMESTAMP_USER_TYPE ? 'timestamp' : 'binary';
    default:
      return name.toLowerCase();
  }
}

function declaredLength(sqlType: string, meta: TediousColumnMetadata): number | undefined {
  const len = meta.dataLength;
  if (len === undefined) return undefined;
  switch (sqlType) {
    case 'varchar':
    case 'varbinary':
    case 'char':
    case 'binary':
      return len === MAX_LENGTH ? -1 : len;
    case 'nvarchar':
    case 'nchar':
      return len === MAX_LENGTH ? -1 : len / 2;
    default:
      return undefined;
  }
}

export function describeColumn(meta: TediousColumnMetadata, ordinal: number): ColumnInfo {
  const sqlType = sqlTypeName(meta);
  const column: ColumnInfo = { ordinal, name: meta.colName, sqlType };
  const length = declaredLength(sqlType, meta);
  if (length !== undefined) column.length = length;
  if (sqlType === 'decimal' || sqlType === 'numeric') {
    column.precision = meta.precision;
    column.scale = meta.scale;
  } else if (sqlType === 'money') {
    column.precision = 19;
    column.scale = 4;
  } else if (sqlType === 'smallmoney') {
    column.precision = 10;
    column.scale = 4;
  } else if (sqlType === 'time' || sqlType === 'datetime2' || sqlType === 'datetimeoffset') {
    column.scale = meta.scale ?? 7;
  }
  if (meta.flags !== undefined) column.nullable = (meta.flags & NULLABLE_FLAG) !== 0;
  return column;
}

// ---- formatting helpers ------------------------------------------------------------------------

const pad = (n: number, width: number) => String(n).padStart(width, '0');

/** Fraction of a second in 100 ns units (0..9_999_999) from a tedious Date. */
function fraction7(d: Date): number {
  const delta = (d as Date & { nanosecondsDelta?: number }).nanosecondsDelta;
  const sub = typeof delta === 'number' ? Math.round(delta * 1e7) : 0;
  return d.getUTCMilliseconds() * 10_000 + sub;
}

function fractionText(d: Date, scale: number): string {
  if (scale <= 0) return '';
  return `.${pad(fraction7(d), 7).slice(0, Math.min(scale, 7))}`;
}

function datePart(d: Date): string {
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)}`;
}

function timePart(d: Date): string {
  return `${pad(d.getUTCHours(), 2)}:${pad(d.getUTCMinutes(), 2)}:${pad(d.getUTCSeconds(), 2)}`;
}

export function formatDate(d: Date): string {
  return datePart(d);
}

export function formatTime(d: Date, scale = 7): string {
  return `${timePart(d)}${fractionText(d, scale)}`;
}

export function formatDateTime(d: Date, scale: number): string {
  return `${datePart(d)} ${timePart(d)}${fractionText(d, scale)}`;
}

/** Hex as SSMS shows it: '0x' + upper-case, capped at MAX_BINARY_BYTES with an explicit marker. */
export function formatBinary(buf: Uint8Array): string {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (b.length <= MAX_BINARY_BYTES) return `0x${b.toString('hex').toUpperCase()}`;
  const shown = b.subarray(0, MAX_BINARY_BYTES).toString('hex').toUpperCase();
  return `0x${shown}… (truncated, ${b.length.toLocaleString('en-US')} bytes)`;
}

export function capText(s: string): string {
  if (s.length <= MAX_TEXT_CHARS) return s;
  return `${s.slice(0, MAX_TEXT_CHARS)}… (truncated, ${s.length.toLocaleString('en-US')} characters)`;
}

/** Plain (non-exponent) decimal text for a finite double, e.g. 1.2345678901234567e19 -> '12345678901234567000'. */
function plainNumber(v: number): string {
  const s = String(v);
  if (!/e/i.test(s)) return s;
  const [mantissa = '0', expText = '0'] = s.split(/e/i);
  const exp = Number(expText);
  const negative = mantissa.startsWith('-');
  const digits = mantissa.replace(/^-/, '').replace('.', '');
  const intLen = (mantissa.replace(/^-/, '').split('.')[0] ?? '').length + exp;
  let out: string;
  if (intLen <= 0) out = `0.${'0'.repeat(-intLen)}${digits}`;
  else if (intLen >= digits.length) out = digits + '0'.repeat(intLen - digits.length);
  else out = `${digits.slice(0, intLen)}.${digits.slice(intLen)}`;
  return negative ? `-${out}` : out;
}

export interface ExactResult {
  text: string;
  /** False when the double could not represent the stored value exactly. */
  exact: boolean;
}

/**
 * Fallback for an unpatched driver: formats a decimal/numeric/money value delivered as a double. The unscaled integer
 * is recovered with Math.round(v * 10^scale); below 1e15 that is exact, so the text is exact with
 * `scale` digits. Otherwise the double's shortest round-trip text is returned (approximate).
 */
export function formatScaledNumber(v: number, scale: number): ExactResult {
  if (!Number.isFinite(v)) return { text: String(v), exact: false };
  const s = Math.max(0, Math.min(scale, 38));
  const unscaled = Math.round(v * 10 ** s);
  if (Math.abs(unscaled) < EXACT_UNSCALED_LIMIT) {
    const negative = unscaled < 0;
    const digits = String(Math.abs(unscaled)).padStart(s + 1, '0');
    const text = s === 0 ? digits : `${digits.slice(0, digits.length - s)}.${digits.slice(digits.length - s)}`;
    return { text: negative ? `-${text}` : text, exact: true };
  }
  return { text: plainNumber(v), exact: false };
}

/** real (float32) as its shortest float32 round-trip number, e.g. 3.3999999521443642e38 -> 3.4e38. */
export function shortestReal(v: number): number {
  if (!Number.isFinite(v) || v === 0) return v;
  for (let p = 1; p <= 9; p++) {
    const candidate = Number(v.toPrecision(p));
    if (Math.fround(candidate) === v) return candidate;
  }
  return v;
}

// ---- converters ----------------------------------------------------------------------------------

export type Converter = (value: unknown) => CellValue;

/** Receives a callback when a value had to be shown approximately (decimal precision loss). */
export type LossyListener = () => void;

function variantValue(value: unknown): CellValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) {
    const hasSub = typeof (value as Date & { nanosecondsDelta?: number }).nanosecondsDelta === 'number';
    return formatDateTime(value, hasSub ? 7 : 3);
  }
  if (value instanceof Uint8Array) return formatBinary(value);
  return capText(String(value));
}

function asDate(value: unknown): Date | undefined {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value : undefined;
}

/** Builds the per-column converter once per result set (hot path: called for every cell). */
export function createConverter(column: ColumnInfo, onLossy?: LossyListener): Converter {
  const scale = column.scale;
  switch (column.sqlType) {
    case 'int':
    case 'smallint':
    case 'tinyint':
    case 'float':
      return (v) => (v === null || v === undefined ? null : typeof v === 'number' ? v : Number(v));
    case 'real':
      return (v) => (v === null || v === undefined ? null : shortestReal(Number(v)));
    case 'bigint':
      return (v) => (v === null || v === undefined ? null : String(v));
    case 'bit':
      return (v) => (v === null || v === undefined ? null : Boolean(v));
    case 'decimal':
    case 'numeric':
    case 'money':
    case 'smallmoney': {
      const s = scale ?? 0;
      return (v) => {
        if (v === null || v === undefined) return null;
        if (typeof v === 'string') return v;
        const r = formatScaledNumber(Number(v), s);
        if (!r.exact) onLossy?.();
        return r.text;
      };
    }
    case 'date':
      return (v) => {
        const d = asDate(v);
        return d ? formatDate(d) : v === null || v === undefined ? null : String(v);
      };
    case 'time': {
      const s = scale ?? 7;
      return (v) => {
        const d = asDate(v);
        return d ? formatTime(d, s) : v === null || v === undefined ? null : String(v);
      };
    }
    case 'datetime':
    case 'smalldatetime':
    case 'datetime2':
    case 'datetimeoffset': {
      const s = column.sqlType === 'datetime' ? 3 : column.sqlType === 'smalldatetime' ? 0 : (scale ?? 7);
      // The patched driver sends datetimeoffset as text with its offset; a Date is the UTC instant (unpatched).
      const suffix = column.sqlType === 'datetimeoffset' ? ' +00:00' : '';
      return (v) => {
        const d = asDate(v);
        return d ? `${formatDateTime(d, s)}${suffix}` : v === null || v === undefined ? null : String(v);
      };
    }
    case 'uniqueidentifier':
      return (v) => (v === null || v === undefined ? null : String(v).toUpperCase());
    case 'binary':
    case 'varbinary':
    case 'image':
    case 'timestamp':
      return (v) => (v === null || v === undefined ? null : v instanceof Uint8Array ? formatBinary(v) : String(v));
    case 'sql_variant':
      return variantValue;
    default:
      // char/varchar/nchar/nvarchar/text/ntext/xml and CLR UDTs (geography, geometry, hierarchyid -> bytes).
      return (v) => {
        if (v === null || v === undefined) return null;
        if (typeof v === 'string') return capText(v);
        if (v instanceof Uint8Array) return formatBinary(v);
        return variantValue(v);
      };
  }
}

/** Convenience for tests and one-off conversions. */
export function convertValue(value: unknown, column: ColumnInfo): CellValue {
  return createConverter(column)(value);
}
