/**
 * Isomorphic shared types. Safe to import from main, preload-free renderer code and contracts.
 * Keep this file free of runtime dependencies other than zod.
 */
import { z } from 'zod';

export type AppErrorKind = 'sql' | 'connection' | 'validation' | 'internal' | 'cancelled';

/** Serialisable error shape. This is the only error form that crosses the IPC boundary. */
export interface AppError {
  /** Stable machine code, e.g. 'invalid_input', 'not_implemented', 'login_failed'. */
  code: string;
  kind: AppErrorKind;
  /** User-facing message. Never contains passwords, stack traces or row data. */
  message: string;
  /** SQL Server error number, when kind is 'sql' or 'connection'. */
  number?: number;
  severity?: number;
  state?: number;
  line?: number;
}

export const AppErrorSchema = z.object({
  code: z.string(),
  kind: z.enum(['sql', 'connection', 'validation', 'internal', 'cancelled']),
  message: z.string(),
  number: z.number().optional(),
  severity: z.number().optional(),
  state: z.number().optional(),
  line: z.number().optional(),
});

/** ISO-8601 timestamp string. */
export type IsoDateString = string;
