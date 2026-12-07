import { describe, expect, it } from 'vitest';
import type { TabExecution } from '@features/query-execution/renderer';
import { autoView, errorCount, formatClockDuration, resultTabLabel, runningStatusText, truncationText } from './view';
import { buildMessageLines, formatCompletionTime, messagesToText } from './messages';

const exec = (patch: Partial<TabExecution>): TabExecution => ({
  executionId: 'e1',
  status: 'executing',
  startedAt: '2026-12-05T09:31:00.000Z',
  resultSets: [],
  messages: [],
  previewLimit: 10_000,
  ...patch,
});

const rs = (rows: number, patch = {}) => ({
  resultIndex: 0,
  columns: [],
  rows: Array.from({ length: rows }, () => []),
  received: rows,
  done: true,
  truncated: false,
  version: 1,
  ...patch,
});

describe('results view text', () => {
  it('labels result tabs like SSMS', () => {
    expect(resultTabLabel(0, 1, 120)).toBe('Results (120 rows)');
    expect(resultTabLabel(1, 3, 8)).toBe('Results 2 (8 rows)');
    expect(resultTabLabel(0, 2, 1)).toBe('Results 1 (1 row)');
    expect(resultTabLabel(0, 2, 12345)).toBe('Results 1 (12,345 rows)');
  });

  it('describes the running state', () => {
    expect(runningStatusText(exec({ batchIndex: 1, batchCount: 3 }))).toBe('Executing batch 2 of 3…');
    expect(
      runningStatusText(exec({ status: 'receiving', resultSets: [rs(10, { received: 45000, done: false })] })),
    ).toBe('Receiving 45,000 rows…');
    expect(runningStatusText(exec({ status: 'cancelling' }))).toBe('Cancelling…');
    expect(runningStatusText(exec({}))).toBe('Executing…');
  });

  it('explains truncation precisely and never when not truncated', () => {
    expect(truncationText(rs(5), 10_000)).toBeNull();
    expect(truncationText(rs(10_000, { received: 100_000, truncated: true }), 10_000)).toBe(
      'Showing the first 10,000 of 100,000 rows received. Raise the preview limit in Settings to load more.',
    );
    expect(truncationText(rs(10_000, { received: 45_000, truncated: true, done: false }), 10_000)).toBe(
      'Showing the first 10,000 rows; 45,000 received so far. Raise the preview limit in Settings to load more.',
    );
  });

  it('does not tell the user to raise the preview limit when the memory limit stopped storage', () => {
    // Preview limit 1,000,000, but the per-query memory budget stopped storing at 540,000 rows.
    expect(truncationText(rs(540_000, { received: 1_000_000, truncated: true }), 1_000_000)).toBe(
      'Showing the first 540,000 of 1,000,000 rows received: the memory limit for results was reached (see Messages).',
    );
  });

  it('auto-selects Messages only when the execution ended without result sets', () => {
    expect(autoView(undefined)).toEqual({ kind: 'result', index: 0 });
    expect(autoView(exec({}))).toEqual({ kind: 'result', index: 0 });
    expect(autoView(exec({ status: 'completed' }))).toEqual({ kind: 'messages' });
    expect(autoView(exec({ status: 'failed' }))).toEqual({ kind: 'messages' });
    expect(autoView(exec({ status: 'failed', resultSets: [rs(1)] }))).toEqual({ kind: 'result', index: 0 });
  });

  it('counts errors without double-counting the execution error', () => {
    const sqlError = { kind: 'error' as const, text: 'x', at: '' };
    expect(errorCount(exec({ messages: [sqlError], error: { code: 'sql', kind: 'sql', message: 'x' } }))).toBe(1);
    expect(errorCount(exec({ error: { code: 'conn', kind: 'connection', message: 'x' } }))).toBe(1);
    expect(errorCount(exec({ error: { code: 'cancelled', kind: 'cancelled', message: 'x' } }))).toBe(0);
  });

  it('shows and counts a non-SQL execution error once when it is already listed as a message', () => {
    const at = '2026-12-05T09:31:00.000Z';
    const go = 'GO repeat count must be between 1 and 10000.';
    // invalid GO (main) and a rejected execute such as not_connected (renderer) list the error AND set it.
    const invalidGo = exec({
      status: 'failed',
      finishedAt: at,
      messages: [{ kind: 'error', text: `${go} (line 2). Nothing was sent to the server.`, at }],
      error: { code: 'invalid_go', kind: 'validation', message: go },
    });
    const rejected = exec({
      status: 'failed',
      finishedAt: at,
      messages: [{ kind: 'error', text: 'Local is not connected.', at }],
      error: { code: 'not_connected', kind: 'connection', message: 'Local is not connected.' },
    });
    for (const e of [invalidGo, rejected]) {
      expect(errorCount(e)).toBe(1);
      expect(buildMessageLines(e).filter((l) => l.tone === 'error' || l.tone === 'app')).toHaveLength(1);
    }
    // A connection loss after an unrelated SQL error still gets its own line.
    const lost = exec({
      status: 'failed',
      messages: [{ kind: 'error', text: "Invalid object name 'x'.", at }],
      error: { code: 'connection_lost', kind: 'connection', message: 'The connection was lost.' },
    });
    expect(errorCount(lost)).toBe(2);
    expect(buildMessageLines(lost).some((l) => l.label === 'Connection error')).toBe(true);
  });

  it('formats durations', () => {
    expect(formatClockDuration(1234)).toBe('00:00:01.234');
  });
});

describe('messages panel lines', () => {
  const at = '2026-12-05T09:31:02.123Z';

  it('formats SQL errors SSMS-style with editor lines, PRINT/info as text, rowcounts secondary', () => {
    const lines = buildMessageLines(
      exec({
        status: 'failed',
        messages: [
          { kind: 'print', text: 'hello', at },
          { kind: 'info', text: "Changed database context to 'x'.", number: 5701, severity: 10, at },
          { kind: 'rowcount', text: '(3 rows affected)', at },
          {
            kind: 'error',
            text: "Invalid object name 'dbo.Nope'.",
            number: 208,
            severity: 16,
            state: 1,
            line: 3,
            editorLine: 7,
            at,
          },
        ],
        error: { code: 'sql', kind: 'sql', message: "Invalid object name 'dbo.Nope'.", number: 208 },
        finishedAt: at,
        durationMs: 1234,
      }),
    );
    expect(lines.map((l) => [l.tone, l.text])).toEqual([
      ['primary', 'hello'],
      ['primary', "Changed database context to 'x'."],
      ['secondary', '(3 rows affected)'],
      ['error', "Msg 208, Level 16, State 1, Line 3\nInvalid object name 'dbo.Nope'."],
      ['secondary', `Completion time: ${formatCompletionTime(at)}`],
      ['secondary', 'Total execution time: 00:00:01.234'],
    ]);
    expect(lines[3]!.editorLine).toBe(7);
    expect(formatCompletionTime(at)).toMatch(/^2026-12-0\dT\d\d:\d\d:02\.123[+-]\d\d:\d\d$/);
  });

  it('labels connection and internal failures and never duplicates a completion footer', () => {
    const conn = buildMessageLines(
      exec({ status: 'failed', error: { code: 'x', kind: 'connection', message: 'Lost' } }),
    );
    expect(conn[0]).toMatchObject({ label: 'Connection error', text: 'Lost', tone: 'app' });
    const internal = buildMessageLines(
      exec({ status: 'failed', error: { code: 'internal', kind: 'internal', message: 'Oops' } }),
    );
    expect(messagesToText(internal)).toBe('SQL Studio error: Oops');
    const own = buildMessageLines(
      exec({ status: 'completed', finishedAt: at, messages: [{ kind: 'system', text: 'Completion time: x', at }] }),
    );
    expect(own).toHaveLength(1);
  });

  it('reports cancellation', () => {
    const lines = buildMessageLines(exec({ status: 'cancelled' }));
    expect(lines[0]).toMatchObject({ tone: 'warning', text: 'Query was cancelled.' });
  });
});
