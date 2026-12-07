/**
 * Guards the vendored tedious patch (patches/tedious@<version>.patch, ADR 0009): the installed tedious
 * must be the exact version the patch was written and validated against, and its value parser must
 * decode decimal/numeric/money/smallmoney/datetimeoffset (and date/time/real inside sql_variant) exactly when
 * `exactValues` is set, while keeping tedious' own (double/Date) semantics when it isn't. DONE events also
 * carry the token's curCmd (rowsAffected excludes SELECT counts).
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readValue } from 'tedious/lib/value-parser';
import { NotEnoughDataError } from 'tedious/lib/token/helpers';
import { RequestTokenHandler } from 'tedious/lib/token/handler';
import { DoneInProcToken, DoneProcToken, DoneToken } from 'tedious/lib/token/token';
import Request from 'tedious/lib/request';
import type Connection from 'tedious/lib/connection';
import type { ParserOptions } from 'tedious/lib/token/stream-parser';
import type { Metadata } from 'tedious/lib/metadata-parser';

/** The tedious version patches/ was validated against. Bump only after re-validating (see ADR 0009). */
const PATCHED_TEDIOUS_VERSION = '20.4.3';

const root = process.cwd();
const tediousDir = dirname(createRequire(join(root, 'package.json')).resolve('tedious/package.json'));

const EXACT = { exactValues: true, useUTC: true, lowerCaseGuids: false } as ParserOptions;
const DEFAULT = { useUTC: true, lowerCaseGuids: false } as ParserOptions;

function meta(name: string, extra: Partial<{ precision: number; scale: number; dataLength: number }> = {}) {
  return { type: { name }, ...extra } as unknown as Metadata;
}

function decode(buf: Buffer, m: Metadata, options = EXACT): unknown {
  const result = readValue(buf, 0, m, options);
  expect(result.offset).toBe(buf.length);
  return result.value;
}

/** DecimalN/NumericN row bytes: length, sign (1 = positive), magnitude little-endian. */
function decimalBytes(unscaled: bigint, size: 4 | 8 | 12 | 16): Buffer {
  const buf = Buffer.alloc(2 + size);
  buf[0] = size + 1;
  buf[1] = unscaled < 0n ? 0 : 1;
  let magnitude = unscaled < 0n ? -unscaled : unscaled;
  for (let i = 0; i < size; i++) {
    buf[2 + i] = Number(magnitude & 0xffn);
    magnitude >>= 8n;
  }
  return buf;
}

/** MoneyN row bytes: length 8, high int32, low uint32 (units of 1/10000). */
function moneyBytes(units: bigint): Buffer {
  const buf = Buffer.alloc(9);
  buf[0] = 8;
  const twos = BigInt.asUintN(64, units);
  buf.writeUInt32LE(Number(twos >> 32n), 1);
  buf.writeUInt32LE(Number(twos & 0xffffffffn), 5);
  return buf;
}

const DAYS_TO_UNIX_EPOCH = 719162; // 0001-01-01 -> 1970-01-01

/** DateTimeOffset row bytes for a UTC instant (ISO without zone), stored offset and scale. */
function dtoBytes(utcIso: string, ticksWithinSecond: number, offsetMinutes: number, scale: number): Buffer {
  const ms = Date.parse(`${utcIso}Z`);
  const days = Math.floor(ms / 86_400_000) + DAYS_TO_UNIX_EPOCH;
  const ticks = (ms - Math.floor(ms / 86_400_000) * 86_400_000) * 10_000 + ticksWithinSecond;
  const timeLength = scale <= 2 ? 3 : scale <= 4 ? 4 : 5;
  const buf = Buffer.alloc(1 + timeLength + 5);
  buf[0] = timeLength + 5;
  buf.writeUIntLE(ticks / 10 ** (7 - scale), 1, timeLength);
  buf.writeUIntLE(days, 1 + timeLength, 3);
  buf.writeInt16LE(offsetMinutes, 1 + timeLength + 3);
  return buf;
}

/** sql_variant row bytes: total length, base type id, prop byte count, props, value. */
function variantBytes(baseType: number, props: number[], value: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32LE(2 + props.length + value.length);
  return Buffer.concat([head, Buffer.from([baseType, props.length, ...props]), value]);
}

const VARIANT = { date: 0x28, time: 0x29, datetime2: 0x2a, smalldatetime: 0x3a, real: 0x3b } as const;

/** Days from 0001-01-01 for an ISO date. */
const daysOf = (iso: string) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 86_400_000) + DAYS_TO_UNIX_EPOCH;

function timeBytes(ticks: number, scale: number): Buffer {
  const length = scale <= 2 ? 3 : scale <= 4 ? 4 : 5;
  const buf = Buffer.alloc(length);
  buf.writeUIntLE(ticks / 10 ** (7 - scale), 0, length);
  return buf;
}

function dateBytes(iso: string): Buffer {
  const buf = Buffer.alloc(3);
  buf.writeUIntLE(daysOf(iso), 0, 3);
  return buf;
}

describe('tedious patch (ADR 0009)', () => {
  it('is applied to the exact tedious version it was validated against', () => {
    const installed = JSON.parse(readFileSync(join(tediousDir, 'package.json'), 'utf8')) as { version: string };
    const workspace = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8');
    const hint =
      `tedious is ${installed.version} but patches/tedious@${PATCHED_TEDIOUS_VERSION}.patch was validated against ` +
      `${PATCHED_TEDIOUS_VERSION}. Re-create and re-validate the patch (docs/decisions/0009-numeric-precision.md).`;
    expect(installed.version, hint).toBe(PATCHED_TEDIOUS_VERSION);
    expect(workspace, hint).toContain(
      `tedious@${PATCHED_TEDIOUS_VERSION}: patches/tedious@${PATCHED_TEDIOUS_VERSION}.patch`,
    );
    expect(existsSync(join(root, `patches/tedious@${PATCHED_TEDIOUS_VERSION}.patch`)), hint).toBe(true);
    expect(existsSync(join(tediousDir, 'lib/exact-values.js')), 'patch not applied: run corepack pnpm install').toBe(
      true,
    );
  });

  it('accepts and validates the exactValues connection option', async () => {
    const { Connection } = await import('tedious');
    const options = (exactValues?: unknown) =>
      new Connection({ server: 'localhost', options: { exactValues } as never }).config.options as {
        exactValues: boolean;
      };
    expect(options().exactValues).toBe(false);
    expect(options(true).exactValues).toBe(true);
    expect(() => options('yes')).toThrow(/exactValues/);
  });

  it('decodes decimal/numeric exactly for every storage size, keeping trailing zeros to scale', () => {
    const d = (unscaled: bigint, size: 4 | 8 | 12 | 16, precision: number, scale: number, type = 'DecimalN') =>
      decode(decimalBytes(unscaled, size), meta(type, { precision, scale }));
    expect(d(1250n, 4, 9, 2)).toBe('12.50');
    expect(d(15000n, 8, 18, 4)).toBe('1.5000');
    expect(d(999999999999999999n, 8, 18, 4, 'NumericN')).toBe('99999999999999.9999');
    expect(d(-999999999999999999n, 8, 18, 4, 'NumericN')).toBe('-99999999999999.9999');
    expect(d(1234567890123456789012345678n, 12, 28, 4)).toBe('123456789012345678901234.5678');
    expect(d(123456789012345678901234567890n, 16, 38, 10)).toBe('12345678901234567890.1234567890');
    expect(d(10n ** 38n - 1n, 16, 38, 0)).toBe('99999999999999999999999999999999999999');
    expect(d(-(10n ** 38n - 1n), 16, 38, 0)).toBe('-99999999999999999999999999999999999999');
    expect(d(12345678901234567890123456789012345678n, 16, 38, 38)).toBe('0.12345678901234567890123456789012345678');
    expect(d(1n, 16, 38, 10)).toBe('0.0000000001');
    expect(d(-1n, 4, 9, 4)).toBe('-0.0001');
    expect(d(0n, 8, 18, 4)).toBe('0.0000');
    expect(d(-0n, 4, 9, 0)).toBe('0');
  });

  it('decodes money and smallmoney exactly with 4 decimal places', () => {
    expect(decode(moneyBytes(9223372036854775807n), meta('MoneyN'))).toBe('922337203685477.5807');
    expect(decode(moneyBytes(-9223372036854775808n), meta('MoneyN'))).toBe('-922337203685477.5808');
    expect(decode(moneyBytes(-5000n), meta('MoneyN'))).toBe('-0.5000');
    expect(decode(moneyBytes(0n), meta('MoneyN'))).toBe('0.0000');
    expect(decode(moneyBytes(9223372036854775807n).subarray(1), meta('Money'))).toBe('922337203685477.5807');

    const small = (units: number, name = 'MoneyN') => {
      const buf = Buffer.alloc(5);
      buf[0] = 4;
      buf.writeInt32LE(units, 1);
      return decode(name === 'SmallMoney' ? buf.subarray(1) : buf, meta(name));
    };
    expect(small(2147483647)).toBe('214748.3647');
    expect(small(-2147483648)).toBe('-214748.3648');
    expect(small(10000, 'SmallMoney')).toBe('1.0000');
  });

  it('decodes datetimeoffset as local wall-clock text with the stored offset', () => {
    const dto = (utc: string, sub: number, offset: number, scale: number) =>
      decode(dtoBytes(utc, sub, offset, scale), meta('DateTimeOffset', { scale }));
    // 2024-02-29 23:59:59.1234567 -08:00 is stored as UTC 2024-03-01 07:59:59.1234567.
    expect(dto('2024-03-01T07:59:59.123', 4567, -480, 7)).toBe('2024-02-29 23:59:59.1234567 -08:00');
    expect(dto('2024-06-01T17:30:00.123', 4567, -330, 7)).toBe('2024-06-01 12:00:00.1234567 -05:30');
    expect(dto('2024-12-31T15:00:00.000', 1, 840, 7)).toBe('2025-01-01 05:00:00.0000001 +14:00');
    expect(dto('2024-06-01T11:00:00.120', 0, 60, 2)).toBe('2024-06-01 12:00:00.12 +01:00');
    expect(dto('2024-06-01T12:00:00.000', 0, 0, 0)).toBe('2024-06-01 12:00:00 +00:00');
    expect(dto('0001-01-01T14:00:00.000', 0, -840, 7)).toBe('0001-01-01 00:00:00.0000000 -14:00');
    expect(dto('9999-12-31T23:59:59.999', 9999, 0, 7)).toBe('9999-12-31 23:59:59.9999999 +00:00');
    expect(dto('1900-03-01T00:00:00.000', 0, -1, 0)).toBe('1900-02-28 23:59:00 -00:01');
  });

  it('decodes date/time/datetime2/smalldatetime/real inside sql_variant like the base type', () => {
    const v = (buf: Buffer, options = EXACT) => decode(buf, meta('Variant'), options);
    const ticks = (h: number, m: number, sec: number, sub: number) => ((h * 60 + m) * 60 + sec) * 10_000_000 + sub;
    expect(v(variantBytes(VARIANT.date, [], dateBytes('2024-02-29')))).toBe('2024-02-29');
    expect(v(variantBytes(VARIANT.date, [], dateBytes('0001-01-01')))).toBe('0001-01-01');
    expect(v(variantBytes(VARIANT.time, [7], timeBytes(ticks(12, 34, 56, 1234567), 7)))).toBe('12:34:56.1234567');
    expect(v(variantBytes(VARIANT.time, [0], timeBytes(ticks(23, 59, 59, 0), 0)))).toBe('23:59:59');
    expect(v(variantBytes(VARIANT.time, [3], timeBytes(ticks(0, 0, 1, 5_000_000), 3)))).toBe('00:00:01.500');
    const dt2 = (iso: string, t: number, scale: number) =>
      variantBytes(VARIANT.datetime2, [scale], Buffer.concat([timeBytes(t, scale), dateBytes(iso)]));
    expect(v(dt2('2024-02-29', ticks(12, 34, 56, 1_200_000), 2))).toBe('2024-02-29 12:34:56.12');
    expect(v(dt2('9999-12-31', ticks(23, 59, 59, 9_999_999), 7))).toBe('9999-12-31 23:59:59.9999999');
    const sdt = Buffer.alloc(4);
    sdt.writeUInt16LE(daysOf('2024-02-29') - daysOf('1900-01-01'), 0);
    sdt.writeUInt16LE(12 * 60 + 34, 2);
    expect(v(variantBytes(VARIANT.smalldatetime, [], sdt))).toBe('2024-02-29 12:34:00');
    const real = (n: number) => {
      const b = Buffer.alloc(4);
      b.writeFloatLE(n);
      return variantBytes(VARIANT.real, [], b);
    };
    expect(v(real(0.1))).toBe(0.1);
    expect(v(real(3.4e38))).toBe(3.4e38);
    expect(v(real(-1.5))).toBe(-1.5);
    // Defaults unchanged: a Date and the raw float32 widened to double.
    expect(v(variantBytes(VARIANT.date, [], dateBytes('2024-02-29')), DEFAULT)).toBeInstanceOf(Date);
    expect(v(real(0.1), DEFAULT)).toBe(Math.fround(0.1));
  });

  it('passes the DONE token curCmd to done/doneInProc/doneProc listeners', () => {
    const request = new Request('SELECT 1', () => undefined);
    const fake = { config: { options: { rowCollectionOnDone: false } }, procReturnStatusValue: undefined };
    const handler = new RequestTokenHandler(fake as unknown as Connection, request);
    const seen: Array<[string, number | undefined, number | undefined]> = [];
    request.on('done', (rowCount, _more, _rst, curCmd) => seen.push(['done', rowCount, curCmd]));
    request.on('doneInProc', (rowCount, _more, _rst, curCmd) => seen.push(['doneInProc', rowCount, curCmd]));
    request.on('doneProc', (rowCount, _more, _status, _rst, curCmd) => seen.push(['doneProc', rowCount, curCmd]));
    const flags = { more: true, sqlError: false, attention: false, serverError: false };
    handler.onDone(new DoneToken({ ...flags, rowCount: 3, curCmd: 0xc5 }));
    handler.onDoneInProc(new DoneInProcToken({ ...flags, rowCount: 1, curCmd: 0xc1 }));
    handler.onDoneProc(new DoneProcToken({ ...flags, rowCount: undefined, curCmd: 0xe0 }));
    expect(seen).toEqual([
      ['done', 3, 0xc5],
      ['doneInProc', 1, 0xc1],
      ['doneProc', undefined, 0xe0],
    ]);
  });

  it('throws NotEnoughDataError on truncated values so the streaming parser waits for more data', () => {
    const cases: [Buffer, Metadata][] = [
      [decimalBytes(10n ** 30n, 16), meta('DecimalN', { precision: 38, scale: 0 })],
      [moneyBytes(1n), meta('MoneyN')],
      [dtoBytes('2024-06-01T12:00:00.000', 0, 60, 7), meta('DateTimeOffset', { scale: 7 })],
    ];
    for (const [buf, m] of cases) {
      expect(() => readValue(buf.subarray(0, buf.length - 1), 0, m, EXACT)).toThrow(NotEnoughDataError);
    }
  });

  it('keeps tedious defaults (doubles, UTC Date) when exactValues is not set', () => {
    const big = decimalBytes(123456789012345678901234567890n, 16);
    expect(decode(big, meta('DecimalN', { precision: 38, scale: 10 }), DEFAULT)).toBe(12345678901234567000);
    expect(decode(moneyBytes(9223372036854775807n), meta('MoneyN'), DEFAULT)).toBe(922337203685477.6);
    const date = decode(
      dtoBytes('2024-03-01T07:59:59.123', 4567, -480, 7),
      meta('DateTimeOffset', { scale: 7 }),
      DEFAULT,
    );
    expect(date).toBeInstanceOf(Date);
    expect((date as Date).toISOString()).toBe('2024-03-01T07:59:59.123Z');
  });
});
