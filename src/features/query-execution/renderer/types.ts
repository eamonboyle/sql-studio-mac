/**
 * Renderer-side execution state: the contract between query-execution (owner, implements the
 * store in executionStore.ts), query-editor (calls executeTab/cancelTab) and query-results
 * (reads TabExecution to render grids and messages).
 *
 * Exported from `@features/query-execution/renderer`:
 *   useExecutionStore                          zustand store, state shape below
 *   useTabExecution(tabId): TabExecution | undefined
 *   executeTab(req: ExecuteRequest): Promise<void>   never auto-retries
 *   cancelTab(tabId): Promise<void>                  targets the tab's current executionId
 *   subscribeQueryEvents(): () => void               called once from App bootstrap
 *   closeTabSession(tabId, force): Promise<{ closed: boolean; openTransactionCount: number | null }>
 *   setTabContext(tabId, profileId, database?, force?): Promise<QuerySessionInfo>
 *                                                    throws IpcClientError 'open_transaction' (see ADR 0008)
 *   useTabSession(tabId): TabSessionContext | undefined
 */
import type { AppError, IsoDateString } from '@shared/types';
import type { ColumnInfo, CellValue, ExecutionStatus, QueryMessage } from '../contracts';

export interface ExecuteRequest {
  tabId: string;
  profileId: string;
  database?: string;
  /** The executed text: the selection if any, else the whole editor. */
  sql: string;
  /** 1-based editor position where `sql` starts (for error line mapping). */
  selection?: { startLine: number; startColumn: number };
}

export interface ResultSetState {
  resultIndex: number;
  /** Ordinal-keyed; names may repeat or be empty. */
  columns: ColumnInfo[];
  /**
   * Stored rows, appended in chunks as 'rows' events arrive. Treat as append-only; consumers
   * read `rows.length` (== stored) and index rows directly. Never mutated after done.
   */
  rows: CellValue[][];
  /** Rows received from the server (may exceed stored rows when the preview limit is hit). */
  received: number;
  /** True once SQL Server finished this result set. */
  done: boolean;
  /** True when received > stored (preview limit reached). Never silently truncate: show this. */
  truncated: boolean;
  /** Increments on every append so React selectors can subscribe cheaply. */
  version: number;
}

export interface TabExecution {
  executionId: string;
  status: ExecutionStatus;
  startedAt: IsoDateString;
  finishedAt?: IsoDateString;
  durationMs?: number;
  batchIndex?: number;
  batchCount?: number;
  resultSets: ResultSetState[];
  /** Appended in place (never copied); `messagesVersion` bumps on every change - memoise on it, not on identity. */
  messages: QueryMessage[];
  messagesVersion?: number;
  rowsAffected?: number;
  error?: AppError;
  /** Preview limit in force for this execution. */
  previewLimit: number;
}

export interface TabSessionContext {
  profileId?: string;
  /** Actual database of the session (updated by USE via 'context' events). */
  database?: string;
  /** null = unknown (e.g. under SET NOEXEC): warn like an open transaction. */
  transactionCount: number | null;
  /** False once the session was lost or closed (reopened by the next execution). */
  connected?: boolean;
}

export interface ExecutionState {
  byTab: Record<string, TabExecution | undefined>;
  sessions: Record<string, TabSessionContext | undefined>;
}
