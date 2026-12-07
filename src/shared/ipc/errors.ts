/**
 * Error + response envelope shared by main and renderer. Isomorphic.
 */
import type { AppError, AppErrorKind } from '../types';

/** What actually crosses the wire for every invoke. Never carries stack traces. */
export type IpcResponse<T> = { ok: true; value: T } | { ok: false; error: AppError };

/**
 * Throw from a main-process handler to return a specific, user-presentable error.
 * Anything else thrown is reported to the renderer as a generic 'internal' error.
 */
export class IpcError extends Error {
  readonly code: string;
  readonly kind: AppErrorKind;
  readonly details: Omit<AppError, 'code' | 'kind' | 'message'>;

  constructor(error: AppError) {
    super(error.message);
    this.name = 'IpcError';
    this.code = error.code;
    this.kind = error.kind;
    const { code: _c, kind: _k, message: _m, ...details } = error;
    this.details = details;
  }

  toAppError(): AppError {
    return { code: this.code, kind: this.kind, message: this.message, ...this.details };
  }
}

export const INTERNAL_ERROR: AppError = Object.freeze({
  code: 'internal',
  kind: 'internal',
  message: 'Something went wrong. See the application log for details.',
});
