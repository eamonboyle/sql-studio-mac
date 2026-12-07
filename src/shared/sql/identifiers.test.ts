import { describe, expect, it } from 'vitest';
import { qualifiedName, quoteIdentifier, quoteString, unquoteIdentifier } from './identifiers';

describe('identifiers', () => {
  it.each([
    ['Users', '[Users]'],
    ['weird]name', '[weird]]name]'],
    [']', '[]]]'],
    ['a.b', '[a.b]'],
    ['select', '[select]'],
    ['名前 😀', '[名前 😀]'],
    ['', '[]'],
    ["o'brien", "[o'brien]"],
  ])('quoteIdentifier(%j)', (input, out) => {
    expect(quoteIdentifier(input)).toBe(out);
    expect(unquoteIdentifier(out)).toBe(input);
  });

  it('qualifiedName', () => {
    expect(qualifiedName('dbo', 'T')).toBe('[dbo].[T]');
    expect(qualifiedName('s]', 'T', 'db')).toBe('[db].[s]]].[T]');
    expect(qualifiedName('dbo', 'T', '')).toBe('[dbo].[T]');
  });

  it('quoteString', () => {
    expect(quoteString("it's")).toBe("N'it''s'");
    expect(quoteString('')).toBe("N''");
    expect(quoteString('日本')).toBe("N'日本'");
  });

  it('unquoteIdentifier handles double quotes and bare names', () => {
    expect(unquoteIdentifier('"a""b"')).toBe('a"b');
    expect(unquoteIdentifier('  plain ')).toBe('plain');
    expect(unquoteIdentifier('[a]]b]')).toBe('a]b');
  });
});
