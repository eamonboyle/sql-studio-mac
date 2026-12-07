/**
 * tedious INFO/ERROR tokens and DONE row counts -> QueryMessage (SSMS conventions). Pure.
 */
import { formatDuration, formatLocalTimestamp } from '@shared/format';
import { mapErrorLine } from '@shared/sql/messages';
import type { QueryMessage } from '../contracts';

/** Subset of tedious' InfoMessageToken / ErrorMessageToken. */
export interface ServerMessageToken {
  number: number;
  state: number;
  class: number;
  message: string;
  procName?: string;
  lineNumber?: number;
}

export interface MessageContext {
  batchIndex: number;
  /** 1-based line of the batch within the executed text. */
  batchStartLine: number;
  /** 1-based editor line where the executed text starts. */
  selectionStartLine: number;
  at?: Date;
}

/** Informational messages SSMS hides (5701 database context changed, 5703 language changed). */
const HIDDEN_INFO_NUMBERS = new Set([5701, 5703]);

export function isHiddenInfo(token: Pick<ServerMessageToken, 'number'>): boolean {
  return HIDDEN_INFO_NUMBERS.has(token.number);
}

export function serverMessage(token: ServerMessageToken, isError: boolean, ctx: MessageContext): QueryMessage {
  const at = (ctx.at ?? new Date()).toISOString();
  // PRINT arrives as an INFO token with number 0 and class 0.
  const kind: QueryMessage['kind'] = isError ? 'error' : token.number === 0 && token.class === 0 ? 'print' : 'info';
  const message: QueryMessage = { kind, text: token.message, batchIndex: ctx.batchIndex, at };
  if (kind === 'print') return message;
  message.number = token.number;
  message.severity = token.class;
  message.state = token.state;
  if (token.procName) message.procName = token.procName;
  if (token.lineNumber !== undefined && token.lineNumber > 0) {
    message.line = token.lineNumber;
    // Lines inside a procedure/trigger body are not editor lines.
    if (!token.procName)
      message.editorLine = mapErrorLine(ctx.batchStartLine, token.lineNumber, ctx.selectionStartLine);
  }
  return message;
}

export function rowCountMessage(count: number, batchIndex: number, at = new Date()): QueryMessage {
  return {
    kind: 'rowcount',
    text: `(${count} ${count === 1 ? 'row' : 'rows'} affected)`,
    batchIndex,
    at: at.toISOString(),
  };
}

export function systemMessage(text: string, at = new Date(), batchIndex?: number): QueryMessage {
  return { kind: 'system', text, at: at.toISOString(), ...(batchIndex !== undefined ? { batchIndex } : {}) };
}

export function completionMessage(finishedAt: Date, durationMs: number): QueryMessage {
  return systemMessage(
    `Completion time: ${formatLocalTimestamp(finishedAt)} (duration ${formatDuration(durationMs)})`,
    finishedAt,
  );
}

export const SESSION_LOST_TEXT =
  "Connection lost. The session's temporary tables, SET options and open transactions are gone (the server rolls back uncommitted work).";

/** `transactionCount`: re-read @@TRANCOUNT, undefined when unknown, 'closed' when the session is already gone. */
export function cancelledText(transactionCount: number | undefined | 'closed'): string {
  if (transactionCount === 'closed') return 'Query cancelled.';
  const tran =
    transactionCount === undefined
      ? 'any open transaction remains open'
      : `any open transaction remains open (@@TRANCOUNT = ${transactionCount})`;
  return `Query cancelled. Statements that completed before cancellation are not rolled back automatically; ${tran}.`;
}
