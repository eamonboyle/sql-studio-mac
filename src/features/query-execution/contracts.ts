/**
 * Query execution contracts. Isomorphic: zod + types only.
 *
 * Main streams ExecutionEvents on 'query:event' (batched rows, ≤ every ~50ms / 1000 rows).
 * Every event carries { tabId, executionId }; the renderer drops events for stale executions.
 */
import { z } from 'zod';
import { defineEvent, defineInvoke, output, payload } from '@shared/ipc/contract';
import type { AppError, IsoDateString } from '@shared/types';

export type ExecutionStatus =
  'idle' | 'connecting' | 'executing' | 'receiving' | 'completed' | 'failed' | 'cancelling' | 'cancelled';

export interface ColumnInfo {
  ordinal: number;
  /** As returned by SQL Server; may be '' or duplicated - never key by name. */
  name: string;
  /** Lower-case base SQL Server type name: 'int', 'nvarchar', 'decimal', 'datetime2', 'timestamp', 'geography'... */
  sqlType: string;
  /** Declared length in characters (char/nchar/varchar/nvarchar) or bytes (binary/varbinary); -1 = max. */
  length?: number;
  precision?: number;
  scale?: number;
  nullable?: boolean;
  /**
   * The driver returns this column's values approximately (IEEE-754 doubles). Not set by the current
   * main process: the patched tedious returns decimal/numeric/money exactly (ADR 0009). Kept so the
   * grid can flag a column should a lossy type reappear.
   */
  precisionWarning?: boolean;
  /** Short user-facing note about how values are shown (driver limitation), for a header tooltip. */
  note?: string;
}

/** 'decimal(38,10)', 'nvarchar(max)', 'datetime2(7)', 'int' ... for headers and tooltips. */
export function formatColumnType(column: Pick<ColumnInfo, 'sqlType' | 'length' | 'precision' | 'scale'>): string {
  const t = column.sqlType;
  if (t === 'decimal' || t === 'numeric') return `${t}(${column.precision ?? 18},${column.scale ?? 0})`;
  if (t === 'time' || t === 'datetime2' || t === 'datetimeoffset') {
    return column.scale === undefined ? t : `${t}(${column.scale})`;
  }
  if (column.length !== undefined && /^(n?(var)?char|(var)?binary)$/.test(t)) {
    return `${t}(${column.length === -1 ? 'max' : column.length})`;
  }
  return t;
}

/**
 * Cell values as delivered to the renderer:
 * - bigint/decimal/numeric/money/smallmoney -> string (no precision loss)
 * - date/time/datetime/datetime2/smalldatetime/datetimeoffset -> ISO-like string, NO timezone conversion
 * - uniqueidentifier -> string; binary/varbinary/image -> '0x' hex; xml -> string
 */
export type CellValue = null | string | number | boolean;

export interface QueryMessage {
  kind: 'info' | 'print' | 'error' | 'rowcount' | 'system';
  text: string;
  number?: number;
  severity?: number;
  state?: number;
  /** Line reported by SQL Server, relative to the batch. */
  line?: number;
  /** Line mapped back to the editor (1-based), when known. */
  editorLine?: number;
  procName?: string;
  batchIndex?: number;
  at: IsoDateString;
}

interface ExecutionRef {
  tabId: string;
  executionId: string;
}

export type ExecutionEvent = ExecutionRef &
  (
    | { type: 'status'; status: ExecutionStatus }
    | { type: 'batch'; batchIndex: number; batchCount: number; startLine: number }
    | { type: 'resultSet'; resultIndex: number; columns: ColumnInfo[] }
    | {
        type: 'rows';
        resultIndex: number;
        /** May be empty: progress-only update once the preview limit is reached. */
        rows: CellValue[][];
        received: number;
        /** Flow-control sequence; the renderer acknowledges it with `query:ack` (see queryAck). */
        seq?: number;
      }
    | { type: 'resultSetDone'; resultIndex: number; received: number; stored: number; truncated: boolean }
    | {
        /**
         * Messages in server order, batched on the row flush cadence (≤ 50 ms / 500 messages). PRINT/info/row-count
         * messages are capped per execution (MESSAGE_LIMIT); errors and system lines never are, and a final system
         * line counts what was not shown.
         */
        type: 'messages';
        messages: QueryMessage[];
      }
    | {
        type: 'context';
        profileId: string;
        database: string;
        /** @@TRANCOUNT; null = unknown (see QuerySessionInfo.transactionCount). */
        transactionCount: number | null;
        /** False once the session was lost/closed (temp tables, SET options and transactions are gone). */
        connected?: boolean;
      }
    | {
        type: 'done';
        status: 'completed' | 'failed' | 'cancelled';
        durationMs: number;
        finishedAt: IsoDateString;
        rowsAffected?: number;
        error?: AppError;
      }
  );

export interface QuerySessionInfo {
  connected: boolean;
  profileId?: string;
  database?: string;
  /**
   * @@TRANCOUNT after the last execution. null = unknown: the post-execution probe returned nothing (e.g. the
   * session is under SET NOEXEC / FMTONLY / PARSEONLY). Treat unknown like an open transaction (warn).
   */
  transactionCount: number | null;
  spid?: number;
}

// ---- channels -------------------------------------------------------------------------------

const TabIdSchema = z.string().min(1).max(100);
const ExecutionIdSchema = z.string().min(1).max(100);
const DatabaseSchema = z.string().min(1).max(128);

export const queryExecute = defineInvoke(
  'query:execute',
  z.object({
    tabId: TabIdSchema,
    profileId: z.string().min(1).max(100),
    database: DatabaseSchema.optional(),
    /** 10 MB cap on submitted SQL text. */
    sql: z.string().min(1).max(10_000_000),
    /** Where the executed text starts in the editor (1-based), for error line mapping. */
    selection: z.object({ startLine: z.number().int().min(1), startColumn: z.number().int().min(1) }).optional(),
    previewLimit: z.number().int().min(1).max(10_000_000),
  }),
  output<{ executionId: string }>(),
);

export const queryCancel = defineInvoke(
  'query:cancel',
  z.object({ tabId: TabIdSchema, executionId: ExecutionIdSchema }),
  output<void>(),
);

export const queryCloseSession = defineInvoke(
  'query:closeSession',
  z.object({ tabId: TabIdSchema, force: z.boolean() }),
  /** openTransactionCount null = unknown (refused like an open transaction unless `force`). */
  output<{ closed: boolean; openTransactionCount: number | null }>(),
);

/**
 * Changes the tab's connection/database (docs/decisions/0008-tab-session-context.md).
 * Same profile + other database -> `USE [db]` on the existing session (temp tables survive).
 * Other profile -> closes the session; refused with IpcError 'open_transaction' while
 * @@TRANCOUNT > 0 unless `force` (the server then rolls the transaction back - never commits).
 */
export const querySetContext = defineInvoke(
  'query:setContext',
  z.object({
    tabId: TabIdSchema,
    profileId: z.string().min(1).max(100),
    database: DatabaseSchema.optional(),
    force: z.boolean().optional(),
  }),
  output<QuerySessionInfo>(),
);

/** Renderer acknowledges processed 'rows' events (by seq) so main can pause/resume the stream. */
export const queryAck = defineInvoke(
  'query:ack',
  z.object({ tabId: TabIdSchema, executionId: ExecutionIdSchema, seq: z.number().int().min(0) }),
  output<void>(),
);

export const queryEvent = defineEvent('query:event', payload<ExecutionEvent>());
