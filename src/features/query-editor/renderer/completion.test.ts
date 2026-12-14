import { describe, expect, it } from 'vitest';
import {
  endsInsideCommentOrString,
  identifier,
  qualifierBeforeCursor,
  resolveQualifier,
  statementAt,
  tableReferences,
} from './completion';

describe('tableReferences', () => {
  it('finds tables with and without aliases across joins, comma joins and keywords', () => {
    const sql = `SELECT * FROM dbo.Orders o, Archive.dbo.Old x
      INNER JOIN [Sales].[Order Lines] AS ol ON ol.OrderId = o.Id
      LEFT JOIN Customers ON Customers.Id = o.CustomerId
      WHERE o.Total > 0`;
    expect(tableReferences(sql)).toEqual([
      { schema: 'dbo', name: 'Orders', alias: 'o' },
      { database: 'Archive', schema: 'dbo', name: 'Old', alias: 'x' },
      { schema: 'Sales', name: 'Order Lines', alias: 'ol' },
      { name: 'Customers' },
    ]);
  });

  it('ignores names inside comments and strings, and table variables', () => {
    expect(tableReferences("SELECT 'from fake f' -- join nope n\nFROM @t v JOIN real r ON 1=1")).toEqual([
      { name: 'real', alias: 'r' },
    ]);
  });
});

describe('resolveQualifier', () => {
  const sql = 'UPDATE o SET x = 1 FROM dbo.Orders o JOIN dbo.Lines l ON l.id = o.id';
  it('resolves aliases and bare table names case-insensitively', () => {
    expect(resolveQualifier(sql, 'O')).toEqual({ schema: 'dbo', name: 'Orders', alias: 'o' });
    expect(resolveQualifier(sql, 'lines')).toEqual({ schema: 'dbo', name: 'Lines', alias: 'l' });
    expect(resolveQualifier(sql, 'nope')).toBeUndefined();
  });

  it('refuses ambiguous aliases', () => {
    expect(resolveQualifier('SELECT * FROM a t JOIN b t ON 1=1', 't')).toBeUndefined();
  });
});

describe('statementAt', () => {
  it('limits context to the statement around the cursor (semicolons and GO lines)', () => {
    const sql = 'SELECT 1 FROM a x;\nSELECT x. FROM b x\nGO\nSELECT 2 FROM c x';
    const offset = sql.indexOf('x.') + 2;
    expect(resolveQualifier(statementAt(sql, offset), 'x')).toEqual({ name: 'b', alias: 'x' });
  });
});

describe('qualifierBeforeCursor', () => {
  it('reads the dotted name before the cursor', () => {
    expect(qualifierBeforeCursor('SELECT o.')).toEqual(['o']);
    expect(qualifierBeforeCursor('SELECT [dbo].[Order Lines].Qty')).toEqual(['dbo', 'Order Lines']);
    expect(qualifierBeforeCursor('SELECT 1.5')).toBeUndefined();
    expect(qualifierBeforeCursor('SELECT o')).toBeUndefined();
  });

  it('reads only the trailing reference, including escaped identifiers and embedded dots', () => {
    const prefix = `SELECT t.id, ${'a'.repeat(12_000)}`;
    expect(qualifierBeforeCursor(prefix)).toBeUndefined();
    expect(qualifierBeforeCursor(`${prefix}, [db.1]."a""b".[x]]y].na`)).toEqual(['db.1', 'a"b', 'x]y']);
    expect(qualifierBeforeCursor(`${prefix}, #temp.`)).toEqual(['#temp']);
  });
});

describe('identifier', () => {
  it('brackets names that are reserved or not regular identifiers', () => {
    expect(identifier('Orders')).toBe('Orders');
    expect(identifier('Order Lines')).toBe('[Order Lines]');
    expect(identifier('select')).toBe('[select]');
    expect(identifier('a]b')).toBe('[a]]b]');
  });
});

describe('endsInsideCommentOrString', () => {
  it('detects an open comment or string at the cursor', () => {
    expect(endsInsideCommentOrString('SELECT 1 -- note')).toBe(true);
    expect(endsInsideCommentOrString('SELECT /* open')).toBe(true);
    expect(endsInsideCommentOrString("SELECT N'abc")).toBe(true);
    expect(endsInsideCommentOrString("SELECT 'abc' ")).toBe(false);
    expect(endsInsideCommentOrString("SELECT 'abc'")).toBe(false);
    expect(endsInsideCommentOrString('SELECT /* done */ x')).toBe(false);
  });
});
