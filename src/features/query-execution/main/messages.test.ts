import { describe, expect, it } from 'vitest';
import { formatSqlMessage } from '@shared/sql/messages';
import { cancelledText, completionMessage, rowCountMessage, serverMessage } from './messages';

const ctx = { batchIndex: 1, batchStartLine: 5, selectionStartLine: 10, at: new Date('2026-01-01T00:00:00Z') };

describe('serverMessage', () => {
  it('maps PRINT (number 0, class 0) to a plain print message', () => {
    expect(serverMessage({ number: 0, class: 0, state: 1, message: 'hello', lineNumber: 1 }, false, ctx)).toEqual({
      kind: 'print',
      text: 'hello',
      batchIndex: 1,
      at: '2026-01-01T00:00:00.000Z',
    });
  });

  it('maps RAISERROR severity ≤10 to info with its number', () => {
    const m = serverMessage({ number: 50000, class: 0, state: 1, message: 'step', lineNumber: 2 }, false, ctx);
    expect(m).toMatchObject({ kind: 'info', number: 50000, severity: 0, state: 1, line: 2, editorLine: 15 });
  });

  it('maps errors with SSMS details and the editor line (selection + batch offsets)', () => {
    const m = serverMessage(
      { number: 208, class: 16, state: 1, message: "Invalid object name 'x'.", lineNumber: 3 },
      true,
      ctx,
    );
    expect(m).toMatchObject({ kind: 'error', number: 208, severity: 16, state: 1, line: 3, editorLine: 16 });
    expect(formatSqlMessage(m)).toBe("Msg 208, Level 16, State 1, Line 3\nInvalid object name 'x'.");
  });

  it('does not map lines inside procedures to the editor', () => {
    const m = serverMessage(
      { number: 50000, class: 16, state: 1, message: 'boom', lineNumber: 6, procName: 'dbo.p' },
      true,
      ctx,
    );
    expect(m).toMatchObject({ procName: 'dbo.p', line: 6 });
    expect(m.editorLine).toBeUndefined();
  });
});

describe('message text', () => {
  it('row counts follow SSMS wording', () => {
    expect(rowCountMessage(1, 0).text).toBe('(1 row affected)');
    expect(rowCountMessage(0, 0).text).toBe('(0 rows affected)');
    expect(rowCountMessage(1234, 2)).toMatchObject({ kind: 'rowcount', text: '(1234 rows affected)', batchIndex: 2 });
  });

  it('cancellation never claims a rollback', () => {
    expect(cancelledText(1)).toBe(
      'Query cancelled. Statements that completed before cancellation are not rolled back automatically; any open transaction remains open (@@TRANCOUNT = 1).',
    );
    expect(cancelledText(undefined)).toContain('any open transaction remains open.');
  });

  it('completion message uses local time with offset and the shared duration format', () => {
    expect(completionMessage(new Date('2026-12-05T10:24:51.478Z'), 1234).text).toMatch(
      /^Completion time: \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.478[+-]\d\d:\d\d \(duration 1\.23 s\)$/,
    );
  });
});
