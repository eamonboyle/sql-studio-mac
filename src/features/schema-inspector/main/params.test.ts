import { describe, expect, it } from 'vitest';
import { parseParameterDefaults } from './params';

describe('parseParameterDefaults', () => {
  it('reads procedure defaults, ignoring OUTPUT, comments and nested type parentheses', () => {
    const sql = `-- header comment: @Fake int = 1
CREATE PROCEDURE [dbo].[usp_X]
  @CustomerId int,
  @Country char(2) = 'US', /* @Ignored = 3 */
  @Amount decimal(18, 2) = -1.5,
  @Total int OUTPUT,
  @Label nvarchar(50) = N'it''s, fine' OUTPUT
WITH RECOMPILE
AS
BEGIN
  DECLARE @Local int = 5;
END`;
    expect(Object.fromEntries(parseParameterDefaults(sql))).toEqual({
      '@country': "'US'",
      '@amount': '-1.5',
      '@label': "N'it''s, fine'",
    });
  });

  it('reads function defaults inside the parameter list and stops at RETURNS', () => {
    const sql = `create function dbo.fn(@a int = NULL, @b varchar(10) = 'x', @c int) returns table as return select @a as a where 1 = 1`;
    expect(Object.fromEntries(parseParameterDefaults(sql))).toEqual({ '@a': 'NULL', '@b': "'x'" });
  });

  it('handles procedures with parenthesised parameter lists and no parameters', () => {
    expect(Object.fromEntries(parseParameterDefaults('CREATE PROC p (@x int = 1) AS SELECT @x'))).toEqual({
      '@x': '1',
    });
    expect(parseParameterDefaults('CREATE PROCEDURE p AS SELECT 1 WHERE @@ROWCOUNT = 0').size).toBe(0);
    expect(parseParameterDefaults('not a module').size).toBe(0);
  });
});
