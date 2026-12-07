import { describe, expect, it } from 'vitest';
import { formatSqlMessage, mapErrorLine } from './messages';

describe('formatSqlMessage', () => {
  it('formats errors SSMS style', () => {
    expect(
      formatSqlMessage({
        kind: 'error',
        number: 208,
        severity: 16,
        state: 1,
        line: 3,
        text: "Invalid object name 'dbo.ExampleTable'.",
      }),
    ).toBe("Msg 208, Level 16, State 1, Line 3\nInvalid object name 'dbo.ExampleTable'.");
  });
  it('includes procedure name', () => {
    expect(
      formatSqlMessage({
        kind: 'error',
        number: 50000,
        severity: 16,
        state: 1,
        line: 4,
        procName: 'dbo.usp_X',
        text: 'boom',
      }),
    ).toBe('Msg 50000, Level 16, State 1, Procedure dbo.usp_X, Line 4\nboom');
  });
  it('omits Line when absent', () => {
    expect(formatSqlMessage({ kind: 'error', number: 1, severity: 11, state: 2, text: 't' })).toBe(
      'Msg 1, Level 11, State 2\nt',
    );
  });
  it('info with number gets header; print and rowcount are plain', () => {
    expect(
      formatSqlMessage({
        kind: 'info',
        number: 5701,
        severity: 0,
        state: 2,
        line: 1,
        text: 'Changed database context',
      }),
    ).toContain('Msg 5701');
    expect(formatSqlMessage({ kind: 'print', number: 0, text: 'hello' })).toBe('hello');
    expect(formatSqlMessage({ kind: 'rowcount', text: '(3 rows affected)' })).toBe('(3 rows affected)');
  });
});

describe('mapErrorLine', () => {
  it.each([
    [1, 1, undefined, 1],
    [1, 3, undefined, 3],
    [5, 1, undefined, 5],
    [5, 3, undefined, 7],
    [1, 2, 10, 11],
    [5, 3, 10, 16],
  ])('batch %i server %i selection %s -> %i', (b, s, sel, out) => {
    expect(mapErrorLine(b, s, sel)).toBe(out);
  });
});
