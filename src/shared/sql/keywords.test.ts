import { expect, it } from 'vitest';
import { TSQL_FUNCTIONS, TSQL_KEYWORDS } from './keywords';

it('has no duplicates across keywords and functions', () => {
  const all = [...TSQL_KEYWORDS, ...TSQL_FUNCTIONS];
  expect(new Set(all).size).toBe(all.length);
  expect(TSQL_KEYWORDS).toContain('SELECT');
  expect(TSQL_FUNCTIONS).toContain('GETDATE');
});
