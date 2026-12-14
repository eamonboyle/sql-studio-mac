/**
 * Low-level tedious helpers: open/close a connection with mapped errors, run a parameterised
 * read query and collect rows as plain objects. Main-process only.
 */
import { createRequire } from 'node:module';
import type * as Tedious from 'tedious';
import type { Connection, ConnectionConfiguration, Request } from 'tedious';
import type { AppError } from '@shared/types';
import { mapConnectError, mapRequestError, toIpcError, type ConnectErrorContext, type ServerMessage } from './errors';

export type SqlParamValue = string | number | boolean | bigint | Date | null;
export type SqlParams = Readonly<Record<string, SqlParamValue>>;
export type Row = Record<string, unknown>;

const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const CLOSE_GRACE_MS = 2_000;

// Defer the driver until first use without yielding between a cancellation check and dispatch.
const load = createRequire(import.meta.url);
let driver: typeof Tedious | undefined;
function tedious(): typeof Tedious {
  return (driver ??= load('tedious'));
}

export function createRequest(...args: ConstructorParameters<typeof Request>): Request {
  const { Request } = tedious();
  return new Request(...args);
}

function contextFor(config: ConnectionConfiguration): ConnectErrorContext {
  const auth = config.authentication as { options?: { userName?: string } } | undefined;
  return {
    server: config.server,
    port: config.options?.port,
    instanceName: config.options?.instanceName,
    username: auth?.options?.userName,
    connectTimeoutMs: config.options?.connectTimeout,
  };
}

/**
 * Opens a new tedious connection. Rejects with an IpcError carrying the mapped AppError
 * (auth_failed, unreachable, certificate, instance_lookup, database_unavailable, ...).
 * The returned connection always has an 'error' listener so a dropped socket never crashes main.
 */
export function openTediousConnection(
  config: ConnectionConfiguration,
  onSocketError?: (err: Error) => void,
): Promise<Connection> {
  return new Promise((resolve, reject) => {
    const { Connection } = tedious();
    const connection = new Connection(config);
    const serverMessages: ServerMessage[] = [];
    const onErrorMessage = (token: { number: number; state: number; class: number; message: string }) => {
      serverMessages.push({ number: token.number, state: token.state, class: token.class, message: token.message });
    };
    connection.on('errorMessage', onErrorMessage);
    connection.on('error', (err) => onSocketError?.(err));
    connection.connect((err) => {
      connection.removeListener('errorMessage', onErrorMessage);
      if (err) {
        connection.close();
        reject(toIpcError(mapConnectError(err, { ...contextFor(config), serverMessages })));
        return;
      }
      resolve(connection);
    });
  });
}

export function isOpen(connection: Connection): boolean {
  return !connection.closed;
}

/**
 * Closes a connection and resolves once tedious reports 'end' (or after a short grace period).
 * Closing without COMMIT makes the server roll back any open transaction.
 */
export function closeTediousConnection(connection: Connection): Promise<void> {
  if (connection.closed) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, CLOSE_GRACE_MS);
    connection.once('end', () => {
      clearTimeout(timer);
      resolve();
    });
    connection.close();
  });
}

function addParams(request: Request, params: SqlParams | undefined): void {
  if (!params) return;
  const { TYPES } = tedious();
  for (const [name, value] of Object.entries(params)) {
    if (!PARAM_NAME.test(name)) throw new Error(`Invalid parameter name: ${name}`);
    if (value === null) request.addParameter(name, TYPES.NVarChar, null);
    else if (typeof value === 'string') request.addParameter(name, TYPES.NVarChar, value);
    else if (typeof value === 'boolean') request.addParameter(name, TYPES.Bit, value);
    else if (typeof value === 'bigint') request.addParameter(name, TYPES.BigInt, value.toString());
    else if (value instanceof Date) request.addParameter(name, TYPES.DateTime2, value);
    else if (Number.isInteger(value) && Math.abs(value) <= 2_147_483_647) request.addParameter(name, TYPES.Int, value);
    else if (Number.isSafeInteger(value)) request.addParameter(name, TYPES.BigInt, value);
    else request.addParameter(name, TYPES.Float, value);
  }
}

interface ColumnValue {
  value: unknown;
  metadata: { colName: string };
}

/**
 * Runs one parameterised statement (sp_executesql) and returns every row of every result set as
 * a plain object keyed by column name. Intended for small catalog queries we author, not user SQL.
 */
export function queryRows<T = Row>(
  connection: Connection,
  sql: string,
  params?: SqlParams,
  timeoutMs?: number,
): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const rows: T[] = [];
    const request = createRequest(sql, (err) => {
      if (err) reject(toIpcError(mapRequestError(err)));
      else resolve(rows);
    });
    if (timeoutMs !== undefined) request.setTimeout(timeoutMs);
    request.on('row', (columns: ColumnValue[]) => {
      const row: Row = {};
      for (const column of columns) row[column.metadata.colName] = column.value;
      rows.push(row as T);
    });
    try {
      addParams(request, params);
      connection.execSql(request);
    } catch (err) {
      reject(toIpcError(mapRequestError(err)));
    }
  });
}

/** Runs a parameterless batch (e.g. USE) without sp_executesql so session-level effects persist. */
export function execBatch(connection: Connection, sql: string, timeoutMs?: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = createRequest(sql, (err) => (err ? reject(toIpcError(mapRequestError(err))) : resolve()));
    if (timeoutMs !== undefined) request.setTimeout(timeoutMs);
    connection.execSqlBatch(request);
  });
}

export function appErrorOf(err: unknown): AppError {
  return mapRequestError(err);
}
