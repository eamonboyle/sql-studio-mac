/**
 * Sanitised main-process logger.
 *
 * Allowlist mindset: callers log an event name plus small scalar metadata. The logger
 *   - redacts values whose key looks secret (password, pwd, secret, token, credential),
 *   - drops values whose key looks like SQL text or row data (sql, query, statement, rows, values, ...),
 *   - reduces Error objects to { name, code, number } (messages may echo user data),
 *   - truncates strings and limits nesting depth.
 * Never pass SQL text, result rows, connection strings or passwords - the filters are a safety net.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogMeta = Record<string, unknown>;

export interface LogRecord {
  ts: string;
  level: LogLevel;
  event: string;
  meta?: LogMeta;
}

export type LogSink = (record: LogRecord) => void;

export interface Logger {
  debug(event: string, meta?: LogMeta): void;
  info(event: string, meta?: LogMeta): void;
  warn(event: string, meta?: LogMeta): void;
  error(event: string, meta?: LogMeta): void;
}

const SECRET_KEY = /password|pwd|secret|token|credential|passphrase|apikey|api_key/i;
const CONTENT_KEY =
  /^(sql|query|querytext|statement|text|batch|rows?|values?|cells?|data|result|results|params|parameters)$/i;
const EVENT_NAME = /^[a-z0-9][a-z0-9_.:-]{0,79}$/i;
const MAX_STRING = 200;
const MAX_DEPTH = 3;
const MAX_KEYS = 30;
const MAX_ARRAY = 20;

export const REDACTED = '[redacted]';
export const OMITTED = '[omitted]';

function sanitizeError(err: Error): LogMeta {
  const e = err as Error & { code?: unknown; number?: unknown };
  const out: LogMeta = { name: err.name };
  if (typeof e.code === 'string' || typeof e.code === 'number') out.code = e.code;
  if (typeof e.number === 'number') out.number = e.number;
  return out;
}

export function sanitizeValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  switch (typeof value) {
    case 'string':
      return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…(${value.length})` : value;
    case 'number':
    case 'boolean':
      return value;
    case 'bigint':
      return value.toString();
    case 'function':
    case 'symbol':
      return OMITTED;
  }
  if (value instanceof Error) return sanitizeError(value);
  if (value instanceof Date) return value.toISOString();
  if (depth >= MAX_DEPTH) return OMITTED;
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY).map((v) => sanitizeValue(v, depth + 1));
  }
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return OMITTED;
  return sanitizeMeta(value as LogMeta, depth + 1);
}

export function sanitizeMeta(meta: LogMeta, depth = 0): LogMeta {
  const out: LogMeta = {};
  let count = 0;
  for (const [key, value] of Object.entries(meta)) {
    if (count++ >= MAX_KEYS) {
      out['…'] = OMITTED;
      break;
    }
    if (SECRET_KEY.test(key)) out[key] = REDACTED;
    else if (CONTENT_KEY.test(key)) out[key] = OMITTED;
    else out[key] = sanitizeValue(value, depth);
  }
  return out;
}

export function createLogger(sink: LogSink, options: { minLevel?: LogLevel } = {}): Logger {
  const order: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
  const min = order[options.minLevel ?? 'info'];
  const write = (level: LogLevel, event: string, meta?: LogMeta) => {
    if (order[level] < min) return;
    const record: LogRecord = {
      ts: new Date().toISOString(),
      level,
      event: EVENT_NAME.test(event) ? event : 'invalid_event_name',
    };
    if (meta && Object.keys(meta).length > 0) record.meta = sanitizeMeta(meta);
    try {
      sink(record);
    } catch {
      // Logging must never crash the app.
    }
  };
  return {
    debug: (e, m) => write('debug', e, m),
    info: (e, m) => write('info', e, m),
    warn: (e, m) => write('warn', e, m),
    error: (e, m) => write('error', e, m),
  };
}

export function formatRecord(record: LogRecord): string {
  return JSON.stringify(record);
}
