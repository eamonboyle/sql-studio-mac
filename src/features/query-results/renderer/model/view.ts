/**
 * Results panel text and view selection. Pure (no React) so wording is unit-tested.
 */
import type { TabExecution, ResultSetState } from '@features/query-execution/renderer';

const nf = new Intl.NumberFormat('en-US');
export const formatCount = (n: number) => nf.format(n);

export const plural = (n: number, one: string, many = `${one}s`) => `${formatCount(n)} ${n === 1 ? one : many}`;

/** "Results 1 (120 rows)", or "Results (120 rows)" when there is only one result set. */
export function resultTabLabel(index: number, total: number, rows: number): string {
  const name = total === 1 ? 'Results' : `Results ${index + 1}`;
  return `${name} (${plural(rows, 'row')})`;
}

/** SSMS-style "00:00:01.234" for the Messages panel. */
export function formatClockDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  const h = Math.floor(total / 3_600_000);
  const m = Math.floor((total % 3_600_000) / 60_000);
  const s = Math.floor((total % 60_000) / 1000);
  const msPart = total % 1000;
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${p2(h)}:${p2(m)}:${p2(s)}.${String(msPart).padStart(3, '0')}`;
}

export function isRunning(exec: Pick<TabExecution, 'status'> | undefined): boolean {
  return (
    exec?.status === 'connecting' ||
    exec?.status === 'executing' ||
    exec?.status === 'receiving' ||
    exec?.status === 'cancelling'
  );
}

/** Running-state text next to the spinner. */
export function runningStatusText(exec: TabExecution): string {
  if (exec.status === 'cancelling') return 'Cancelling…';
  if (exec.status === 'connecting') return 'Connecting…';
  const current = exec.resultSets.at(-1);
  if (exec.status === 'receiving' && current && !current.done) {
    return `Receiving ${plural(current.received, 'row')}…`;
  }
  if (exec.batchCount && exec.batchCount > 1 && exec.batchIndex !== undefined) {
    return `Executing batch ${exec.batchIndex + 1} of ${exec.batchCount}…`;
  }
  return 'Executing…';
}

export type ResultsView = { kind: 'result'; index: number } | { kind: 'messages' };

export const viewKey = (v: ResultsView) => (v.kind === 'messages' ? 'messages' : `result-${v.index}`);

export function parseViewKey(key: string): ResultsView {
  if (key === 'messages') return { kind: 'messages' };
  const index = Number(key.replace('result-', ''));
  return { kind: 'result', index: Number.isInteger(index) && index >= 0 ? index : 0 };
}

/**
 * Automatic view: the first result set once one exists; Messages when the execution finished
 * (or failed) without any result set; otherwise the (empty) results view while running.
 */
export function autoView(exec: TabExecution | undefined): ResultsView {
  if (!exec) return { kind: 'result', index: 0 };
  if (exec.resultSets.length > 0) return { kind: 'result', index: 0 };
  if (isRunning(exec)) return { kind: 'result', index: 0 };
  return { kind: 'messages' };
}

/**
 * Why rows stopped being stored: the preview limit, or (fewer rows than the limit) a memory budget in main.
 * null when nothing was cut.
 */
export function truncationCause(
  rs: Pick<ResultSetState, 'rows' | 'truncated'>,
  previewLimit: number,
): 'preview' | 'memory' | null {
  if (!rs.truncated) return null;
  return rs.rows.length < previewLimit ? 'memory' : 'preview';
}

/** Banner text when the preview limit or a memory limit cut the result set. Never silent. */
export function truncationText(
  rs: Pick<ResultSetState, 'rows' | 'received' | 'done' | 'truncated'>,
  previewLimit: number,
): string | null {
  const cause = truncationCause(rs, previewLimit);
  if (!cause) return null;
  const shown = formatCount(rs.rows.length);
  const counts = rs.done
    ? `Showing the first ${shown} of ${formatCount(rs.received)} rows received`
    : `Showing the first ${shown} rows; ${formatCount(rs.received)} received so far`;
  if (cause === 'memory') return `${counts}: the memory limit for results was reached (see Messages).`;
  return `${counts}. Raise the preview limit in Settings to load more.`;
}

/**
 * True when the execution-level error needs its own line: it is not a cancellation, not a SQL error
 * summarising listed SQL errors, and not already listed as an error message (invalid GO, rejected
 * execute and session-open failures are both messaged and set as the error).
 */
export function showsExecutionError(exec: Pick<TabExecution, 'error' | 'messages'>): boolean {
  const err = exec.error;
  if (!err || err.kind === 'cancelled') return false;
  const errors = exec.messages.filter((m) => m.kind === 'error');
  if (err.kind === 'sql' && errors.length > 0) return false;
  return !errors.some((m) => m.text.startsWith(err.message));
}

/** Number of error messages (SQL errors and an execution-level error not already listed). */
export function errorCount(exec: TabExecution | undefined): number {
  if (!exec) return 0;
  const sqlErrors = exec.messages.filter((m) => m.kind === 'error').length;
  return sqlErrors + (showsExecutionError(exec) ? 1 : 0);
}
