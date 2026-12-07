/**
 * query-history contracts. Isomorphic: zod + types only.
 * History stores SQL text and metadata only, never results. Opt-in (settings + per-profile).
 */
import { z } from 'zod';
import { defineEvent, defineInvoke, output, payload } from '@shared/ipc/contract';

export const HISTORY_FILE = 'history.json';
export const HISTORY_VERSION = 1;
/** Statements larger than this are not recorded (counted and logged without their text). */
export const MAX_HISTORY_SQL_BYTES = 1_048_576;
export const MAX_HISTORY_PAGE = 500;

export const HistoryStatusSchema = z.enum(['completed', 'failed', 'cancelled']);
export type HistoryStatus = z.infer<typeof HistoryStatusSchema>;

export const HistoryEntrySchema = z.object({
  id: z.string().min(1).max(100),
  sql: z.string(),
  profileId: z.string().min(1).max(100),
  /** Profile name at execution time (the profile may be renamed or deleted later). */
  profileName: z.string().max(256),
  database: z.string().max(256).optional(),
  /** ISO timestamp of when the execution started. */
  executedAt: z.string(),
  durationMs: z.number().int().min(0),
  status: HistoryStatusSchema,
  rowsAffected: z.number().int().min(0).optional(),
});
export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;

export const HistoryFileSchema = z.object({ entries: z.array(HistoryEntrySchema) });

export const HistoryListInputSchema = z.object({
  /** Case-insensitive substring of the SQL text. */
  query: z.string().max(1000).optional(),
  profileId: z.string().max(100).optional(),
  database: z.string().max(256).optional(),
  status: HistoryStatusSchema.optional(),
  limit: z.number().int().min(1).max(MAX_HISTORY_PAGE),
  offset: z.number().int().min(0).default(0),
});
export type HistoryListInput = z.input<typeof HistoryListInputSchema>;

export interface HistoryFacets {
  profiles: { id: string; name: string }[];
  databases: string[];
}

export interface HistoryListResult {
  /** Newest first. */
  entries: HistoryEntry[];
  /** Entries matching the filters (before limit/offset). */
  total: number;
  /** Distinct values across ALL entries, for the filter dropdowns. */
  facets: HistoryFacets;
}

export const historyList = defineInvoke('history:list', HistoryListInputSchema, output<HistoryListResult>());
export const historyDelete = defineInvoke(
  'history:delete',
  z.object({ id: z.string().min(1).max(100) }),
  output<void>(),
);
export const historyClear = defineInvoke('history:clear', z.undefined(), output<void>());
/** Entries were added, deleted or cleared. */
export const historyChanged = defineEvent('history:changed', payload<{ total: number }>());
