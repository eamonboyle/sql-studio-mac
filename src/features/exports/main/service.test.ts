import { describe, expect, it } from 'vitest';
import { sanitizeFileStem } from './service';

describe('sanitizeFileStem', () => {
  it.each([
    ['Query 1', 'Query 1'],
    ['a/b:c*d?"e"<f>|g', 'a b c d e f g'],
    ['  ..hidden.. ', 'hidden'],
    ['', 'Query'],
    [undefined, 'Query'],
    ['///', 'Query'],
    ['x'.repeat(200), 'x'.repeat(80)],
  ])('%j -> %j', (input, expected) => {
    expect(sanitizeFileStem(input)).toBe(expected);
  });
});
