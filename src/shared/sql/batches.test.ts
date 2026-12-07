import { describe, expect, it } from 'vitest';
import { MAX_GO_REPEAT, splitBatches } from './batches';

const ok = (sql: string) => {
  const r = splitBatches(sql);
  if ('error' in r) throw new Error(`unexpected error: ${r.error.message}`);
  return r.batches;
};
const summary = (sql: string) => ok(sql).map((b) => [b.text.trim(), b.startLine, b.repeat]);

describe('splitBatches: separators', () => {
  const cases: Array<[string, string, Array<[string, number, number]>]> = [
    ['no GO', 'SELECT 1', [['SELECT 1', 1, 1]]],
    [
      'simple',
      'SELECT 1\nGO\nSELECT 2',
      [
        ['SELECT 1', 1, 1],
        ['SELECT 2', 3, 1],
      ],
    ],
    ['GO at start', 'GO\nSELECT 1', [['SELECT 1', 2, 1]]],
    ['trailing GO no newline', 'SELECT 1\nGO', [['SELECT 1', 1, 1]]],
    ['trailing GO + newline', 'SELECT 1\nGO\n', [['SELECT 1', 1, 1]]],
    [
      'lowercase / mixed',
      'SELECT 1\ngo\nSELECT 2\nGo\nSELECT 3',
      [
        ['SELECT 1', 1, 1],
        ['SELECT 2', 3, 1],
        ['SELECT 3', 5, 1],
      ],
    ],
    [
      'whitespace around',
      'SELECT 1\n   GO   \nSELECT 2',
      [
        ['SELECT 1', 1, 1],
        ['SELECT 2', 3, 1],
      ],
    ],
    [
      'tab around',
      'SELECT 1\n\tGO\t\nSELECT 2',
      [
        ['SELECT 1', 1, 1],
        ['SELECT 2', 3, 1],
      ],
    ],
    [
      'CRLF',
      'SELECT 1\r\nGO\r\nSELECT 2\r\n',
      [
        ['SELECT 1', 1, 1],
        ['SELECT 2', 3, 1],
      ],
    ],
    [
      'count',
      'SELECT 1\nGO 5\nSELECT 2',
      [
        ['SELECT 1', 1, 5],
        ['SELECT 2', 3, 1],
      ],
    ],
    ['count + comment', 'SELECT 1\nGO 3 -- three\n', [['SELECT 1', 1, 3]]],
    [
      'comment only after GO',
      'SELECT 1\nGO -- done\nSELECT 2',
      [
        ['SELECT 1', 1, 1],
        ['SELECT 2', 3, 1],
      ],
    ],
    [
      'block comment after GO',
      'SELECT 1\nGO /* x */\nSELECT 2',
      [
        ['SELECT 1', 1, 1],
        ['SELECT 2', 3, 1],
      ],
    ],
    ['GO as identifier prefix', 'SELECT 1\nGOTO label', [['SELECT 1\nGOTO label', 1, 1]]],
    ['GO after code on line is text', 'SELECT 1 GO\nSELECT 2', [['SELECT 1 GO\nSELECT 2', 1, 1]]],
    ['empty batches skipped, lines kept', '\n\nGO\nGO\n-- c\nGO\n\nSELECT 1\nGO\n', [['SELECT 1', 7, 1]]],
    ['empty input', '', []],
    ['whitespace input', '  \n \n', []],
    ['only comments', '/* a */\n-- b\nGO\nSELECT 1', [['SELECT 1', 4, 1]]],
    ['consecutive GO with count after empty', 'GO 3\nSELECT 1', [['SELECT 1', 2, 1]]],
  ];
  it.each(cases)('%s', (_n, sql, expected) => {
    expect(summary(sql)).toEqual(expected);
  });
});

describe('splitBatches: GO must not split inside literals/comments', () => {
  const cases: Array<[string, string]> = [
    ['single-quoted string', "SELECT 'a\nGO\nb'"],
    ['N string', "SELECT N'a\nGO\nb'"],
    ['escaped quote then GO', "SELECT 'it''s\nGO\nstill'"],
    ['double-quoted identifier', 'SELECT 1 AS "a\nGO\nb"'],
    ['bracket identifier', 'SELECT 1 AS [a\nGO\nb]'],
    ['bracket with ]] escape', 'SELECT 1 AS [a]]\nGO\nb]'],
    ['line comment swallowing quote', "-- it's\nSELECT 1\n-- GO\nSELECT 2"],
    ['block comment', '/*\nGO\n*/SELECT 1'],
    ['nested block comment', '/* a /* b */\nGO\n still comment */ SELECT 1'],
    ['dash inside string', "SELECT '--'\n"],
    ['block opener inside string', "SELECT '/*'\nSELECT 1\n"],
  ];
  it.each(cases)('%s', (_n, sql) => {
    expect(ok(sql)).toHaveLength(1);
  });

  it('resumes splitting after literals close', () => {
    const b = summary("SELECT 'x\nGO\ny'\nGO\nSELECT [a\nGO]\nGO\nSELECT 3 /* c\nGO */\nGO\nSELECT 4");
    expect(b.map((x) => x[1])).toEqual([1, 5, 8, 11]);
    expect(b).toHaveLength(4);
  });

  it('line comment does not leak into next line', () => {
    expect(ok("SELECT 1 -- it's\nGO\nSELECT 2")).toHaveLength(2);
  });
});

describe('splitBatches: offsets and text', () => {
  it('startOffset/text slice the input', () => {
    const sql = 'SELECT 1\r\nGO\r\n\r\nSELECT 2\nGO 2\nSELECT 3';
    const b = ok(sql);
    expect(b.map((x) => x.startLine)).toEqual([1, 3, 6]);
    for (const x of b) expect(sql.slice(x.startOffset, x.startOffset + x.text.length)).toBe(x.text);
    expect(b[1]!.text).toBe('\r\nSELECT 2\n');
    expect(b[1]!.repeat).toBe(2);
    expect(b[1]!.startOffset).toBe(sql.indexOf('\r\n\r\nSELECT') + 2);
  });

  it('leading blank lines inside a batch are kept so server line maps to startLine + n - 1', () => {
    const b = ok('SELECT 1\nGO\n\n\nSELECT bad');
    expect(b[1]!.startLine).toBe(3);
    expect(b[1]!.text.split('\n')[2]).toBe('SELECT bad');
  });

  it('handles many batches', () => {
    const sql = Array.from({ length: 500 }, (_, i) => `SELECT ${i}\nGO`).join('\n');
    const b = ok(sql);
    expect(b).toHaveLength(500);
    expect(b[499]!.startLine).toBe(999);
  });
});

describe('splitBatches: invalid GO', () => {
  const cases: Array<[string, string, number]> = [
    ['GO 0', 'SELECT 1\nGO 0', 2],
    ['GO -1', 'GO -1', 1],
    ['GO abc', 'SELECT 1\n\nGO abc', 3],
    ['GO 5 extra', 'GO 5 extra', 1],
    ['GO;', 'SELECT 1\nGO;', 2],
    ['GO 1.5', 'GO 1.5', 1],
    ['too large', `GO ${MAX_GO_REPEAT + 1}`, 1],
    ['unterminated comment after GO', 'GO /* x', 1],
  ];
  it.each(cases)('%s', (_n, sql, line) => {
    const r = splitBatches(sql);
    expect('error' in r && r.error.line).toBe(line);
    expect('error' in r && r.error.message.length).toBeGreaterThan(5);
  });

  it('accepts max count', () => {
    expect(ok(`SELECT 1\nGO ${MAX_GO_REPEAT}`)[0]!.repeat).toBe(MAX_GO_REPEAT);
  });
});
