import { describe, expect, it } from 'vitest';
import type { ColumnInfo } from '../contracts';
import { formatColumnType } from '../contracts';
import {
  MAX_BINARY_BYTES,
  MAX_TEXT_CHARS,
  convertValue,
  createConverter,
  describeColumn,
  formatScaledNumber,
  shortestReal,
  type TediousColumnMetadata,
} from './convert';

const meta = (name: string, extra: Partial<TediousColumnMetadata> = {}): TediousColumnMetadata => ({
  colName: 'c',
  type: { name },
  flags: 9,
  userType: 0,
  ...extra,
});

/** Date as tedious builds it with useUTC: UTC fields = stored wall clock, sub-ms in nanosecondsDelta. */
function tediousDate(iso: string, nanosecondsDelta?: number): Date {
  const d = new Date(`${iso}Z`);
  if (nanosecondsDelta !== undefined) Object.defineProperty(d, 'nanosecondsDelta', { value: nanosecondsDelta });
  return d;
}

const col = (m: TediousColumnMetadata): ColumnInfo => describeColumn(m, 0);

describe('describeColumn', () => {
  it('maps tedious types (incl. nullable N variants) to SQL Server type names', () => {
    const cases: Array<[TediousColumnMetadata, string]> = [
      [meta('IntN', { dataLength: 1 }), 'tinyint'],
      [meta('IntN', { dataLength: 2 }), 'smallint'],
      [meta('IntN', { dataLength: 4 }), 'int'],
      [meta('IntN', { dataLength: 8 }), 'bigint'],
      [meta('Int'), 'int'],
      [meta('FloatN', { dataLength: 4 }), 'real'],
      [meta('FloatN', { dataLength: 8 }), 'float'],
      [meta('MoneyN', { dataLength: 4 }), 'smallmoney'],
      [meta('MoneyN', { dataLength: 8 }), 'money'],
      [meta('DateTimeN', { dataLength: 4 }), 'smalldatetime'],
      [meta('DateTimeN', { dataLength: 8 }), 'datetime'],
      [meta('BitN'), 'bit'],
      [meta('DecimalN', { precision: 38, scale: 10 }), 'decimal'],
      [meta('NumericN', { precision: 18, scale: 4 }), 'numeric'],
      [meta('Variant'), 'sql_variant'],
      [meta('UDT', { udtInfo: { typeName: 'geography' } }), 'geography'],
      [meta('Binary', { dataLength: 8, userType: 80, flags: 0 }), 'timestamp'],
      [meta('Binary', { dataLength: 8 }), 'binary'],
      [meta('UniqueIdentifier'), 'uniqueidentifier'],
      [meta('DateTimeOffset', { scale: 7 }), 'datetimeoffset'],
      [meta('Xml'), 'xml'],
      [meta('NText'), 'ntext'],
    ];
    expect(cases.map(([m]) => col(m).sqlType)).toEqual(cases.map(([, t]) => t));
  });

  it('reports lengths in characters (-1 = max), precision/scale and nullability', () => {
    expect(col(meta('NVarChar', { dataLength: 400 }))).toMatchObject({
      sqlType: 'nvarchar',
      length: 200,
      nullable: true,
    });
    expect(col(meta('NVarChar', { dataLength: 65535 })).length).toBe(-1);
    expect(col(meta('VarBinary', { dataLength: 65535 })).length).toBe(-1);
    expect(col(meta('Char', { dataLength: 10, flags: 8 }))).toMatchObject({ length: 10, nullable: false });
    // Exact values come from the patched driver (ADR 0009): no precision warnings or driver notes.
    const decimal = col(meta('DecimalN', { precision: 38, scale: 10 }));
    expect(decimal).toMatchObject({ precision: 38, scale: 10 });
    expect(decimal).not.toHaveProperty('precisionWarning');
    const money = col(meta('MoneyN', { dataLength: 8 }));
    expect(money).toMatchObject({ precision: 19, scale: 4 });
    expect(money).not.toHaveProperty('precisionWarning');
    const dto = col(meta('DateTimeOffset', { scale: 3 }));
    expect(dto).toMatchObject({ scale: 3 });
    expect(dto).not.toHaveProperty('note');
  });

  it('formats a column type label', () => {
    expect(formatColumnType(col(meta('DecimalN', { precision: 38, scale: 10 })))).toBe('decimal(38,10)');
    expect(formatColumnType(col(meta('NVarChar', { dataLength: 65535 })))).toBe('nvarchar(max)');
    expect(formatColumnType(col(meta('VarChar', { dataLength: 60 })))).toBe('varchar(60)');
    expect(formatColumnType(col(meta('DateTime2', { scale: 7 })))).toBe('datetime2(7)');
    expect(formatColumnType(col(meta('IntN', { dataLength: 4 })))).toBe('int');
  });
});

describe('convertValue', () => {
  const c = (m: TediousColumnMetadata, v: unknown) => convertValue(v, col(m));

  it('keeps NULL as null for every type', () => {
    for (const name of ['IntN', 'BitN', 'DecimalN', 'Date', 'Time', 'DateTime2', 'VarBinary', 'NVarChar', 'Variant']) {
      expect(c(meta(name, { dataLength: 4, precision: 10, scale: 2 }), null)).toBeNull();
    }
  });

  it('numbers: ints/float as numbers, bigint as string, real as its shortest float32 text', () => {
    expect(c(meta('IntN', { dataLength: 4 }), 2147483647)).toBe(2147483647);
    expect(c(meta('IntN', { dataLength: 1 }), 255)).toBe(255);
    expect(c(meta('IntN', { dataLength: 8 }), '9223372036854775807')).toBe('9223372036854775807');
    expect(c(meta('FloatN', { dataLength: 8 }), 1.7976931348623157e308)).toBe(1.7976931348623157e308);
    expect(c(meta('FloatN', { dataLength: 4 }), 3.3999999521443642e38)).toBe(3.4e38);
    expect(c(meta('FloatN', { dataLength: 4 }), 0.10000000149011612)).toBe(0.1);
    expect(shortestReal(Math.fround(1 / 3))).toBe(0.33333334);
  });

  it('bit -> boolean', () => {
    expect(c(meta('BitN'), true)).toBe(true);
    expect(c(meta('BitN'), false)).toBe(false);
  });

  it('passes exact strings from the patched driver through unchanged', () => {
    let lossy = 0;
    const dec = createConverter(col(meta('DecimalN', { precision: 38, scale: 10 })), () => lossy++);
    expect(dec('12345678901234567890.1234567890')).toBe('12345678901234567890.1234567890');
    expect(c(meta('MoneyN', { dataLength: 8 }), '922337203685477.5807')).toBe('922337203685477.5807');
    expect(c(meta('DateTimeOffset', { scale: 7 }), '2024-02-29 23:59:59.1234567 -05:30')).toBe(
      '2024-02-29 23:59:59.1234567 -05:30',
    );
    expect(c(meta('Variant'), '1.5000')).toBe('1.5000');
    expect(lossy).toBe(0);
  });

  it('unpatched fallback: decimal/numeric/money doubles -> exact strings with scale digits when possible', () => {
    const dec = (p: number, s: number) => meta('DecimalN', { precision: p, scale: s });
    expect(c(dec(5, 2), 3.5)).toBe('3.50');
    expect(c(dec(12, 2), -0.05)).toBe('-0.05');
    expect(c(dec(38, 10), 1e-10)).toBe('0.0000000001');
    expect(c(dec(18, 4), 99999999999.9999)).toBe('99999999999.9999');
    expect(c(dec(10, 0), 42)).toBe('42');
    expect(c(meta('MoneyN', { dataLength: 4 }), 214748.3647)).toBe('214748.3647');
    expect(c(meta('MoneyN', { dataLength: 4 }), -214748.3648)).toBe('-214748.3648');
    expect(c(meta('MoneyN', { dataLength: 8 }), 0.0001)).toBe('0.0001');
  });

  it('unpatched fallback: decimal beyond 15 digits -> approximate plain text and a lossy callback', () => {
    let lossy = 0;
    const conv = createConverter(col(meta('DecimalN', { precision: 38, scale: 10 })), () => lossy++);
    // tedious delivers 12345678901234567890.1234567890 as the double 12345678901234567000.
    expect(conv(12345678901234567000)).toBe('12345678901234567000');
    expect(conv(-1e28)).toBe('-10000000000000000000000000000');
    expect(lossy).toBe(2);
    expect(formatScaledNumber(922337203685477.6, 4)).toEqual({ text: '922337203685477.6', exact: false });
    expect(formatScaledNumber(1.5e-12, 20)).toEqual({ text: '0.00000000000150000000', exact: true });
  });

  it('dates/times use UTC fields with the column scale (100 ns digits from nanosecondsDelta)', () => {
    expect(c(meta('Date'), tediousDate('2024-02-29T00:00:00.000'))).toBe('2024-02-29');
    expect(c(meta('Date'), tediousDate('0001-01-01T00:00:00.000'))).toBe('0001-01-01');
    expect(c(meta('Time', { scale: 7 }), tediousDate('1970-01-01T23:59:59.999', 0.0009999))).toBe('23:59:59.9999999');
    expect(c(meta('Time', { scale: 3 }), tediousDate('1970-01-01T12:00:00.120', 0))).toBe('12:00:00.120');
    expect(c(meta('Time', { scale: 0 }), tediousDate('1970-01-01T12:00:00.000', 0))).toBe('12:00:00');
    expect(c(meta('DateTimeN', { dataLength: 8 }), tediousDate('2024-02-29T23:59:59.997'))).toBe(
      '2024-02-29 23:59:59.997',
    );
    expect(c(meta('DateTimeN', { dataLength: 4 }), tediousDate('2024-02-29T23:59:00.000'))).toBe('2024-02-29 23:59:00');
    expect(c(meta('DateTime2', { scale: 7 }), tediousDate('2024-02-29T23:59:59.123', 0.0004567))).toBe(
      '2024-02-29 23:59:59.1234567',
    );
    expect(c(meta('DateTime2', { scale: 7 }), tediousDate('0001-01-01T00:00:00.000', 1e-7))).toBe(
      '0001-01-01 00:00:00.0000001',
    );
    expect(c(meta('DateTime2', { scale: 0 }), tediousDate('2020-01-01T00:01:00.000', 0))).toBe('2020-01-01 00:01:00');
    expect(c(meta('DateTimeOffset', { scale: 7 }), tediousDate('2024-03-01T07:59:59.123', 0.0004567))).toBe(
      '2024-03-01 07:59:59.1234567 +00:00',
    );
  });

  it('uniqueidentifier upper-case; binary/rowversion/UDT as 0x hex', () => {
    expect(c(meta('UniqueIdentifier'), '6f9619ff-8b86-d011-b42d-00c04fc964ff')).toBe(
      '6F9619FF-8B86-D011-B42D-00C04FC964FF',
    );
    expect(c(meta('Binary', { dataLength: 8 }), Buffer.from([1, 2, 0xab]))).toBe('0x0102AB');
    expect(c(meta('VarBinary', { dataLength: 100 }), Buffer.alloc(0))).toBe('0x');
    expect(c(meta('Binary', { dataLength: 8, userType: 80 }), Buffer.from('00000000000007d1', 'hex'))).toBe(
      '0x00000000000007D1',
    );
    expect(c(meta('Image'), Buffer.from([0xff]))).toBe('0xFF');
    expect(c(meta('UDT', { udtInfo: { typeName: 'hierarchyid' } }), Buffer.from([0x5a, 0xc0]))).toBe('0x5AC0');
  });

  it('caps very large binary and text values with an explicit marker', () => {
    const big = c(meta('VarBinary', { dataLength: 65535 }), Buffer.alloc(MAX_BINARY_BYTES + 3)) as string;
    expect(big.length).toBe(2 + MAX_BINARY_BYTES * 2 + '… (truncated, 2,097,155 bytes)'.length);
    expect(big.endsWith('… (truncated, 2,097,155 bytes)')).toBe(true);
    const text = c(meta('NVarChar', { dataLength: 65535 }), 'x'.repeat(MAX_TEXT_CHARS + 1)) as string;
    expect(text.endsWith(`… (truncated, ${(MAX_TEXT_CHARS + 1).toLocaleString('en-US')} characters)`)).toBe(true);
    const ok = 'y'.repeat(100_000);
    expect(c(meta('VarChar', { dataLength: 65535 }), ok)).toBe(ok);
  });

  it('strings, xml and JSON text pass through unchanged (unicode intact)', () => {
    const s = 'Unicode: 😀 漢字 مرحبا\r\n\t"quoted"';
    expect(c(meta('NVarChar', { dataLength: 400 }), s)).toBe(s);
    expect(c(meta('Xml'), '<a b="1"/>')).toBe('<a b="1"/>');
    expect(c(meta('Char', { dataLength: 10 }), 'abc       ')).toBe('abc       ');
  });

  it('sql_variant: best effort by runtime type', () => {
    const v = meta('Variant');
    expect(c(v, 42)).toBe(42);
    expect(c(v, 'text')).toBe('text');
    expect(c(v, tediousDate('2024-01-01T12:00:00.123', 0.0004567))).toBe('2024-01-01 12:00:00.1234567');
    expect(c(v, tediousDate('2024-01-01T12:00:00.123'))).toBe('2024-01-01 12:00:00.123');
    expect(c(v, Buffer.from([1]))).toBe('0x01');
  });
});
