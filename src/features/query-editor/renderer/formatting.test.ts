import { describe, expect, it } from 'vitest';
import { formatSql } from './formatting';

const options = { keywordCase: 'upper', indent: 4, tabs: false } as const;

describe('formatSql', () => {
  it('formats each batch with the T-SQL dialect and keeps GO lines verbatim', () => {
    const sql = 'select a,b from [dbo].[t] where x=@x\ngo 2\n-- only a comment\nGO\nselect 1';
    expect(formatSql(sql, options)).toBe(
      [
        'SELECT',
        '    a,',
        '    b',
        'FROM',
        '    [dbo].[t]',
        'WHERE',
        '    x = @x',
        'go 2',
        '-- only a comment',
        'GO',
        'SELECT',
        '    1',
        '',
      ].join('\n'),
    );
  });

  it('honours keyword case and indent settings', () => {
    expect(formatSql('SELECT a FROM t', { keywordCase: 'lower', indent: 2, tabs: false })).toBe(
      'select\n  a\nfrom\n  t\n',
    );
  });

  it('reports invalid GO counts instead of formatting', () => {
    expect(() => formatSql('select 1\nGO 0', options)).toThrow(/Line 2/);
  });
});
