/**
 * Messages panel lines, derived from a TabExecution. Pure.
 *
 * - SQL errors use the SSMS "Msg n, Level n, State n, Line n" header (formatSqlMessage).
 * - Informational messages (severity ≤ 10, e.g. "Changed database context…") and PRINT show
 *   their text only, like SSMS.
 * - An execution-level AppError that is not a SQL error is labelled "Connection error" or
 *   "SQL Studio error" (message only, never a stack trace).
 * - A completion footer (time + duration) is added when query-execution did not emit one.
 */
import type { QueryMessage } from '@features/query-execution/contracts';
import type { TabExecution } from '@features/query-execution/renderer';
import { formatLocalTimestamp } from '@shared/format';
import { formatSqlMessage } from '@shared/sql/messages';
import { formatClockDuration, showsExecutionError } from './view';

export type MessageTone = 'error' | 'warning' | 'primary' | 'secondary' | 'app';

export interface MessageLine {
  kind: QueryMessage['kind'] | 'app';
  tone: MessageTone;
  text: string;
  /** Bold prefix ("Connection error"). */
  label?: string;
  editorLine?: number;
  column?: number;
  gapBefore?: boolean;
}

/** Local wall-clock time with offset, matching the 'Completion time' query-execution emits. */
export function formatCompletionTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : formatLocalTimestamp(d);
}

function messageLine(m: QueryMessage): MessageLine {
  switch (m.kind) {
    case 'error':
      return { kind: m.kind, tone: 'error', text: formatSqlMessage(m), editorLine: m.editorLine };
    case 'info':
    case 'print':
      return { kind: m.kind, tone: 'primary', text: m.text };
    case 'rowcount':
    case 'system':
      return { kind: m.kind, tone: 'secondary', text: m.text };
  }
}

export function buildMessageLines(exec: TabExecution): MessageLine[] {
  const lines = exec.messages.map(messageLine);
  const err = exec.error;
  if (err && showsExecutionError(exec)) {
    if (err.kind === 'connection') {
      lines.push({
        kind: 'app',
        tone: 'app',
        label: 'Connection error',
        text: err.message,
        gapBefore: lines.length > 0,
      });
    } else if (err.kind === 'internal' || err.kind === 'validation') {
      lines.push({
        kind: 'app',
        tone: 'app',
        label: 'SQL Studio error',
        text: err.message,
        gapBefore: lines.length > 0,
      });
    } else if (err.kind === 'sql') {
      lines.push({
        kind: 'error',
        tone: 'error',
        text: formatSqlMessage({
          kind: 'error',
          text: err.message,
          number: err.number,
          severity: err.severity,
          state: err.state,
          line: err.line,
        }),
      });
    }
  }
  const mentionsCancel = exec.messages.some((m) => m.kind === 'system' && /cancel/i.test(m.text));
  if (exec.status === 'cancelled' && !mentionsCancel) {
    lines.push({ kind: 'system', tone: 'warning', text: 'Query was cancelled.', gapBefore: lines.length > 0 });
  }
  const hasCompletion = exec.messages.some((m) => m.kind === 'system' && m.text.startsWith('Completion time'));
  if (exec.finishedAt && !hasCompletion) {
    lines.push({
      kind: 'system',
      tone: 'secondary',
      text: `Completion time: ${formatCompletionTime(exec.finishedAt)}`,
      gapBefore: lines.length > 0,
    });
    if (exec.durationMs !== undefined) {
      lines.push({
        kind: 'system',
        tone: 'secondary',
        text: `Total execution time: ${formatClockDuration(exec.durationMs)}`,
      });
    }
  }
  return lines;
}

export function messagesToText(lines: readonly MessageLine[]): string {
  return lines.map((l) => (l.label ? `${l.label}: ${l.text}` : l.text)).join('\n');
}
