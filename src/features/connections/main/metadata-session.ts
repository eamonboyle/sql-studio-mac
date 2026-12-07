/**
 * Per-profile metadata session: ONE dedicated tedious connection used only for catalog queries
 * we author, with a strict FIFO queue (one request at a time; tedious can't multiplex).
 *
 * Database context: `options.database` switches with `USE [db]` inside the same queue slot as the
 * query, so a query always runs in the database it asked for. Callers may also use fully
 * qualified `[db].sys.*` names without `database`.
 *
 * Connection loss: for non-production profiles the session reopens lazily and retries the
 * failed catalog query once (read-only, our own SQL). Production profiles never reconnect
 * silently: the query fails with `connection_lost` and `onLost` fires.
 */
import type { Connection } from 'tedious';
import { IpcError } from '@shared/ipc/errors';
import type { AppError } from '@shared/types';
import { METADATA_TIMEOUT_MS } from './tedious-config';
import { closeTediousConnection, execBatch, queryRows, type SqlParams } from './tds';

export interface MetadataQueryOptions {
  /** Run the query in this database (switched with USE on the metadata connection). */
  database?: string;
  /** Per-query timeout; default 30 s. */
  timeoutMs?: number;
}

export interface MetadataSessionDeps {
  open(): Promise<Connection>;
  /** Evaluated on each loss, so an environment change applies without reconnecting. */
  allowReconnect(): boolean;
  /** Fires once when the connection drops and the session will not reconnect by itself. */
  onLost?(): void;
  closedError(): AppError;
}

/** [name] with ] doubled, for USE. Rejects empty/oversized names. */
export function bracketQuote(name: string): string {
  if (name.length === 0 || name.length > 128) {
    throw new IpcError({ code: 'invalid_input', kind: 'validation', message: 'Invalid database name.' });
  }
  return `[${name.replace(/]/g, ']]')}]`;
}

function isLost(err: unknown): boolean {
  return err instanceof IpcError && err.code === 'connection_lost';
}

export class MetadataSession {
  private connection: Connection | undefined;
  private currentDatabase: string | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  private opening: Promise<Connection> | undefined;
  private hasOpened = false;

  constructor(private readonly deps: MetadataSessionDeps) {}

  /** Uses an already-open connection (the one that validated the login) as the metadata connection. */
  adopt(connection: Connection): void {
    this.attach(connection);
  }

  get isOpen(): boolean {
    return Boolean(this.connection && !this.connection.closed);
  }

  private attach(connection: Connection): void {
    this.connection = connection;
    this.hasOpened = true;
    this.currentDatabase = undefined;
    connection.on('databaseChange', (db: string) => {
      if (this.connection === connection) this.currentDatabase = db;
    });
    connection.on('end', () => {
      if (this.connection !== connection) return;
      this.connection = undefined;
      this.currentDatabase = undefined;
      if (!this.closed && !this.deps.allowReconnect()) this.deps.onLost?.();
    });
  }

  private async ensureConnection(): Promise<Connection> {
    if (this.closed) throw new IpcError(this.deps.closedError());
    if (this.connection && !this.connection.closed) return this.connection;
    if (this.hasOpened && !this.deps.allowReconnect()) {
      throw new IpcError({
        code: 'connection_lost',
        kind: 'connection',
        message: 'The connection to this production server was lost. Reconnect to continue.',
      });
    }
    this.opening ??= this.deps.open().finally(() => {
      this.opening = undefined;
    });
    const connection = await this.opening;
    if (this.closed) {
      await closeTediousConnection(connection);
      throw new IpcError(this.deps.closedError());
    }
    this.attach(connection);
    return connection;
  }

  private async execute<T>(sql: string, params: SqlParams | undefined, options: MetadataQueryOptions): Promise<T[]> {
    const connection = await this.ensureConnection();
    const timeoutMs = options.timeoutMs ?? METADATA_TIMEOUT_MS;
    if (options.database && options.database !== this.currentDatabase) {
      await execBatch(connection, `USE ${bracketQuote(options.database)};`, timeoutMs);
      this.currentDatabase = options.database;
    }
    return queryRows<T>(connection, sql, params, timeoutMs);
  }

  /** Queues a catalog query. Resolves with rows as plain objects keyed by column name. */
  run<T>(sql: string, params?: SqlParams, options: MetadataQueryOptions = {}): Promise<T[]> {
    const task = async (): Promise<T[]> => {
      try {
        return await this.execute<T>(sql, params, options);
      } catch (err) {
        if (this.closed) throw new IpcError(this.deps.closedError());
        if (isLost(err) && this.deps.allowReconnect()) {
          this.connection = undefined;
          return this.execute<T>(sql, params, options);
        }
        throw err;
      }
    };
    const result = this.queue.then(task, task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** Closes the connection; queued and in-flight queries reject with the closed error. */
  async close(): Promise<void> {
    this.closed = true;
    const connection = this.connection;
    this.connection = undefined;
    const opening = this.opening;
    if (connection) await closeTediousConnection(connection);
    if (opening) await opening.then(closeTediousConnection, () => undefined);
  }
}
