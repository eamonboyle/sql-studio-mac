import { describe, expect, it } from 'vitest';
import { absoluteTime, firstLine, relativeTime } from './format';

const NOW = Date.parse('2026-06-10T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe('history formatting', () => {
  it('describes elapsed time relatively', () => {
    expect(relativeTime(ago(10_000), NOW)).toBe('just now');
    expect(relativeTime(ago(5 * 60_000), NOW)).toBe('5 min ago');
    expect(relativeTime(ago(3_600_000), NOW)).toBe('1 hour ago');
    expect(relativeTime(ago(5 * 3_600_000), NOW)).toBe('5 hours ago');
    expect(relativeTime(ago(26 * 3_600_000), NOW)).toBe('yesterday');
    expect(relativeTime(ago(3 * 86_400_000), NOW)).toBe('3 days ago');
  });

  it('takes the first non-blank line', () => {
    expect(firstLine('\n  \n  select 1\nfrom x')).toBe('select 1');
    expect(firstLine('\r\n-- heading\r/* note */\rSELECT 2\rFROM x')).toBe('SELECT 2');
  });

  it('keeps a history row readable when a stored timestamp is invalid', () => {
    expect(relativeTime('invalid', NOW)).toBe('Invalid Date');
    expect(absoluteTime('invalid')).toBe('Invalid Date');
  });

  it('titles a batch by its first code line, not its leading comments', () => {
    expect(firstLine('-- Weekly revenue\n-- by customer\nSELECT 1')).toBe('SELECT 1');
    expect(firstLine('/* header\n   more */\nUPDATE t SET x = 1')).toBe('UPDATE t SET x = 1');
    expect(firstLine('/* inline */ SELECT 2')).toBe('SELECT 2');
    expect(firstLine('-- only a comment\n')).toBe('-- only a comment');
  });
});
