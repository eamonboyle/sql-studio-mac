import { describe, expect, it } from 'vitest';
import { formatDuration, formatLocalTimestamp } from './format';

describe('formatDuration', () => {
  it.each([
    [0, '0 ms'],
    [42, '42 ms'],
    [999.4, '999 ms'],
    [999.6, '1.00 s'],
    [1234, '1.23 s'],
    [59_994, '59.99 s'],
    [59_996, '1 min 00 s'],
    [65_400, '1 min 05 s'],
    [3_725_000, '1 h 02 min 05 s'],
    [-5, '0 ms'],
  ])('%d ms -> %s', (ms, text) => expect(formatDuration(ms)).toBe(text));
});

describe('formatLocalTimestamp', () => {
  it('shows local time with the offset that maps back to the same instant', () => {
    const d = new Date('2026-12-05T10:24:51.478Z');
    const text = formatLocalTimestamp(d);
    expect(text).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.478[+-]\d\d:\d\d$/);
    expect(new Date(text).getTime()).toBe(d.getTime());
  });
});
