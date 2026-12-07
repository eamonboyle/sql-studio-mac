import type { QueryMessage } from '@features/query-execution/contracts';

/** SSMS-style text, e.g. "Msg 208, Level 16, State 1, Line 3\nInvalid object name 'x'." */
export function formatSqlMessage(
  m: Pick<QueryMessage, 'kind' | 'text' | 'number' | 'severity' | 'state' | 'line' | 'procName'>,
): string {
  if (m.kind !== 'error' && m.kind !== 'info') return m.text;
  // PRINT arrives as number 0 and SSMS shows it as plain text.
  if (m.number === undefined || m.number === 0) return m.text;
  const parts = [`Msg ${m.number}`, `Level ${m.severity ?? 0}`, `State ${m.state ?? 0}`];
  if (m.procName) parts.push(`Procedure ${m.procName}`);
  if (m.line !== undefined) parts.push(`Line ${m.line}`);
  return `${parts.join(', ')}\n${m.text}`;
}

/**
 * Maps a server-reported line (1-based, relative to the batch) to an editor line (1-based).
 * `batchStartLine` is the batch's 1-based line within the executed text; `selectionStartLine` is where the
 * executed text starts in the editor (1 / undefined when the whole document ran).
 */
export function mapErrorLine(batchStartLine: number, serverLine: number, selectionStartLine = 1): number {
  return selectionStartLine + batchStartLine - 1 + serverLine - 1;
}
