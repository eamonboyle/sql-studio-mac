import { describe, expect, it } from 'vitest';
import {
  formatSqlType,
  scriptAlterFromDefinition,
  scriptExecute,
  scriptInsert,
  scriptSelectTop,
  scriptUpdate,
} from './scripts';
import type { ColumnMeta, ParamMeta } from './types';

const col = (o: Partial<ColumnMeta> & { name: string }): ColumnMeta => ({
  typeName: 'int',
  maxLength: 4,
  precision: 10,
  scale: 0,
  isNullable: true,
  isIdentity: false,
  isComputed: false,
  ...o,
});
const obj = { schema: 'dbo', name: 'T' };

describe('formatSqlType', () => {
  it.each([
    [{ typeName: 'nvarchar', maxLength: 100, precision: 0, scale: 0 }, 'nvarchar(50)'],
    [{ typeName: 'nvarchar', maxLength: -1, precision: 0, scale: 0 }, 'nvarchar(max)'],
    [{ typeName: 'nchar', maxLength: 20, precision: 0, scale: 0 }, 'nchar(10)'],
    [{ typeName: 'varchar', maxLength: 30, precision: 0, scale: 0 }, 'varchar(30)'],
    [{ typeName: 'varchar', maxLength: -1, precision: 0, scale: 0 }, 'varchar(max)'],
    [{ typeName: 'varbinary', maxLength: -1, precision: 0, scale: 0 }, 'varbinary(max)'],
    [{ typeName: 'binary', maxLength: 16, precision: 0, scale: 0 }, 'binary(16)'],
    [{ typeName: 'decimal', maxLength: 9, precision: 18, scale: 4 }, 'decimal(18,4)'],
    [{ typeName: 'numeric', maxLength: 5, precision: 10, scale: 0 }, 'numeric(10,0)'],
    [{ typeName: 'datetime2', maxLength: 8, precision: 27, scale: 7 }, 'datetime2(7)'],
    [{ typeName: 'time', maxLength: 5, precision: 16, scale: 3 }, 'time(3)'],
    [{ typeName: 'datetimeoffset', maxLength: 10, precision: 34, scale: 7 }, 'datetimeoffset(7)'],
    [{ typeName: 'float', maxLength: 8, precision: 53, scale: 0 }, 'float'],
    [{ typeName: 'float', maxLength: 4, precision: 24, scale: 0 }, 'float(24)'],
    [{ typeName: 'INT', maxLength: 4, precision: 10, scale: 0 }, 'int'],
    [{ typeName: 'uniqueidentifier', maxLength: 16, precision: 0, scale: 0 }, 'uniqueidentifier'],
    [{ typeName: 'date', maxLength: 3, precision: 10, scale: 0 }, 'date'],
    [{ typeName: 'xml', maxLength: -1, precision: 0, scale: 0 }, 'xml'],
  ])('%j -> %s', (c, out) => expect(formatSqlType(c)).toBe(out));
});

describe('scriptSelectTop', () => {
  it('lists columns, quotes', () => {
    expect(
      scriptSelectTop({ database: 'd', schema: 's', name: 'a]b' }, [col({ name: 'x' }), col({ name: 'y z' })], 1000),
    ).toBe('SELECT TOP (1000) [x], [y z]\nFROM [d].[s].[a]]b];\n');
  });
  it('falls back to *', () => expect(scriptSelectTop(obj, [], 10)).toBe('SELECT TOP (10) *\nFROM [dbo].[T];\n'));
});

describe('scriptInsert', () => {
  it('skips identity, computed, rowversion', () => {
    const s = scriptInsert(obj, [
      col({ name: 'Id', isIdentity: true }),
      col({ name: 'Name', typeName: 'nvarchar', maxLength: 100 }),
      col({ name: 'Calc', isComputed: true }),
      col({ name: 'RV', typeName: 'timestamp', maxLength: 8 }),
      col({ name: 'Qty' }),
    ]);
    expect(s).toBe('INSERT INTO [dbo].[T] ([Name], [Qty])\nVALUES (<Name, nvarchar(50), >, <Qty, int, >);\n');
  });
  it('DEFAULT VALUES when nothing insertable', () => {
    expect(scriptInsert(obj, [col({ name: 'Id', isIdentity: true })])).toContain('DEFAULT VALUES');
  });
});

describe('scriptUpdate', () => {
  const cols = [col({ name: 'Id', isIdentity: true }), col({ name: 'Name', typeName: 'nvarchar', maxLength: 100 })];
  it('WHERE on pk', () => {
    expect(scriptUpdate(obj, cols, ['Id'])).toBe(
      'UPDATE [dbo].[T]\nSET\n    [Name] = <Name, nvarchar(50), >\nWHERE [Id] = <Id, int, >;\n',
    );
  });
  it('composite pk', () => {
    expect(scriptUpdate(obj, [col({ name: 'A' }), col({ name: 'B' })], ['A', 'B'])).toContain(
      'WHERE [A] = <A, int, >\n  AND [B] = <B, int, >;',
    );
  });
  it('no pk uses a syntax-error placeholder, never an unrestricted update', () => {
    expect(scriptUpdate(obj, cols, [])).toContain('WHERE <search condition>;');
  });
});

describe('scriptExecute', () => {
  const p = (o: Partial<ParamMeta> & { name: string }): ParamMeta => ({
    typeName: 'int',
    maxLength: 4,
    precision: 10,
    scale: 0,
    isOutput: false,
    hasDefault: false,
    ...o,
  });
  it('declares outputs and names params', () => {
    const s = scriptExecute({ schema: 'dbo', name: 'usp_X' }, [
      p({ name: '@a', typeName: 'nvarchar', maxLength: 20 }),
      p({ name: '@b', hasDefault: true }),
      p({ name: '@out', isOutput: true, typeName: 'decimal', precision: 9, scale: 2 }),
    ]);
    expect(s).toBe(
      'DECLARE @out decimal(9,2);\nEXEC [dbo].[usp_X]\n    @a = <@a, nvarchar(10), >,\n    @b = <@b, int, >, -- optional\n    @out = @out OUTPUT;\nSELECT @out AS [@out];\n',
    );
  });
  it('no params', () => expect(scriptExecute({ schema: 'dbo', name: 'p' }, [])).toBe('EXEC [dbo].[p];\n'));
});

describe('scriptAlterFromDefinition', () => {
  it.each([
    ['CREATE PROCEDURE dbo.p AS SELECT 1', 'ALTER PROCEDURE dbo.p AS SELECT 1'],
    ['create proc dbo.p as select 1', 'ALTER proc dbo.p as select 1'],
    ['CREATE OR ALTER VIEW v AS SELECT 1', 'ALTER VIEW v AS SELECT 1'],
    [
      '  \n-- hdr\n/* a /* n */ b */\nCREATE   FUNCTION f() RETURNS int AS BEGIN RETURN 1 END',
      '  \n-- hdr\n/* a /* n */ b */\nALTER   FUNCTION f() RETURNS int AS BEGIN RETURN 1 END',
    ],
    ['CREATE TRIGGER t ON x AFTER INSERT AS SELECT 1', 'ALTER TRIGGER t ON x AFTER INSERT AS SELECT 1'],
    ['CREATE /*x*/ VIEW v AS SELECT 1', 'ALTER /*x*/ VIEW v AS SELECT 1'],
    ["CREATE PROC p AS EXEC ('CREATE PROC q AS SELECT 1')", "ALTER PROC p AS EXEC ('CREATE PROC q AS SELECT 1')"],
    ['ALTER PROC p AS SELECT 1', 'ALTER PROC p AS SELECT 1'],
    ['CREATE TABLE t (a int)', 'CREATE TABLE t (a int)'],
    ['CREATE OR REPLACE VIEW v AS SELECT 1', 'CREATE OR REPLACE VIEW v AS SELECT 1'],
    ['', ''],
  ])('%j', (input, out) => expect(scriptAlterFromDefinition(input)).toBe(out));
});
