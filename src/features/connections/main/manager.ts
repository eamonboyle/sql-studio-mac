/**
 * ConnectionManager: the main-process connection lifecycle API shared by every feature.
 * See ../README.md for the contract and usage examples.
 *
 * "Connected" is a logical state per profile: the login was validated, the password is held in
 * memory for the session, and a dedicated metadata connection is open. Every other feature opens
 * its OWN tedious connection via `openConnection()` (one per query tab); nothing is shared.
 */
import type { Connection } from 'tedious';
import { IpcError } from '@shared/ipc/errors';
import type { AppError } from '@shared/types';
import {
  formatServerVersion,
  productNameFor,
  type ConnectionProfile,
  type ConnectionStatus,
  type ConnectionTestResult,
  type ServerInfo,
} from '../contracts';
import type { CredentialStore } from './credentials';
import { mapRequestError } from './errors';
import { MetadataSession, type MetadataQueryOptions } from './metadata-session';
import type { ProfileStore } from './profiles';
import { closeTediousConnection, openTediousConnection, queryRows, type SqlParams } from './tds';
import { buildTediousConfig, type ConnectionPurpose } from './tedious-config';

export interface ManagerLogger {
  info(event: string, meta?: Record<string, unknown>): void;
  warn(event: string, meta?: Record<string, unknown>): void;
  error(event: string, meta?: Record<string, unknown>): void;
}

export interface ConnectionManagerDeps {
  profiles: ProfileStore;
  credentials: CredentialStore;
  log: ManagerLogger;
  /** Called on every status change (main wires this to the `connections:status` event). */
  onStatus?(status: ConnectionStatus): void;
  /** Default program_name for every connection (default 'SQL Studio'). */
  appName?: string;
  /** host_name marker for every connection (tests use it to find their sessions). */
  workstationId?: string;
}

export interface OpenConnectionOptions {
  /** Initial database (default: the profile's default database, else the login's default). */
  database?: string;
  purpose: Exclude<ConnectionPurpose, 'test'>;
  /** program_name override, e.g. 'SQL Studio - Query'. */
  appName?: string;
}

export interface ConnectOptions {
  /** Password typed by the user; otherwise the in-session or saved password is used. */
  password?: string;
  /** Save `password` (encrypted) after a successful login and set rememberPassword. */
  remember?: boolean;
}

export type DisconnectListener = () => void | Promise<void>;
export type StatusListener = (status: ConnectionStatus) => void;

interface LiveProfile {
  password: string;
  metadata: MetadataSession;
  /** Every tedious connection opened for this profile (metadata + feature sessions). */
  connections: Set<Connection>;
}

const SERVER_INFO_SQL = `SELECT
  @@VERSION AS versionText,
  CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(128)) AS productVersion,
  CAST(SERVERPROPERTY('Edition') AS nvarchar(128)) AS edition,
  CAST(SERVERPROPERTY('EngineEdition') AS int) AS engineEdition`;

interface ServerInfoRow {
  versionText: string | null;
  productVersion: string | null;
  edition: string | null;
  engineEdition: number | null;
}

export async function readServerInfo(connection: Connection): Promise<ServerInfo> {
  const [row] = await queryRows<ServerInfoRow>(connection, SERVER_INFO_SQL, undefined, 15_000);
  const productVersion = row?.productVersion ?? '';
  const engineEdition = row?.engineEdition ?? 0;
  return {
    productName: productNameFor(productVersion, engineEdition),
    productVersion,
    edition: row?.edition ?? '',
    engineEdition,
    versionLine: (row?.versionText ?? '').split('\n')[0]?.trim() ?? '',
  };
}

function passwordRequired(profile: ConnectionProfile): IpcError {
  return new IpcError({
    code: 'password_required',
    kind: 'validation',
    message: `Enter the password for ${profile.username} to connect to ${profile.name}.`,
  });
}

function notFound(id: string): IpcError {
  return new IpcError({ code: 'not_found', kind: 'validation', message: `Connection profile ${id} doesn't exist.` });
}

export class ConnectionManager {
  private readonly statuses = new Map<string, ConnectionStatus>();
  private readonly live = new Map<string, LiveProfile>();
  private readonly pending = new Map<string, Promise<ConnectionStatus>>();
  private readonly disconnectListeners = new Map<string, Set<DisconnectListener>>();
  private readonly statusListeners = new Set<StatusListener>();

  constructor(private readonly deps: ConnectionManagerDeps) {}

  // ---- queries ------------------------------------------------------------------------------

  getProfile(profileId: string): ConnectionProfile | undefined {
    return this.deps.profiles.get(profileId);
  }

  getStatus(profileId: string): ConnectionStatus {
    return this.statuses.get(profileId) ?? { profileId, state: 'disconnected' };
  }

  /** Every profile whose state is not 'disconnected'. */
  listStatuses(): ConnectionStatus[] {
    return [...this.statuses.values()];
  }

  isConnected(profileId: string): boolean {
    return this.live.has(profileId) && this.getStatus(profileId).state === 'connected';
  }

  /** Subscribe to status changes (main-process consumers). Returns an unsubscribe function. */
  onStatusChange(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /**
   * Called when the profile disconnects (user action, profile edited/removed, app quit). Use it to
   * tear down per-tab sessions and caches. The manager closes every connection it opened for the
   * profile afterwards anyway. Returns an unsubscribe function.
   */
  onDisconnect(profileId: string, listener: DisconnectListener): () => void {
    let set = this.disconnectListeners.get(profileId);
    if (!set) {
      set = new Set();
      this.disconnectListeners.set(profileId, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }

  // ---- lifecycle ----------------------------------------------------------------------------

  private setStatus(status: ConnectionStatus): ConnectionStatus {
    if (status.state === 'disconnected') this.statuses.delete(status.profileId);
    else this.statuses.set(status.profileId, status);
    this.deps.onStatus?.(status);
    for (const listener of this.statusListeners) {
      try {
        listener(status);
      } catch (err) {
        this.deps.log.error('connections.status_listener_failed', { error: err });
      }
    }
    return status;
  }

  private async resolvePassword(profile: ConnectionProfile, explicit: string | undefined): Promise<string | undefined> {
    if (explicit !== undefined && explicit !== '') return explicit;
    const live = this.live.get(profile.id);
    if (live) return live.password;
    return this.deps.credentials.get(profile.id);
  }

  /**
   * Validates the login by opening the profile's metadata connection and reading server
   * properties. Idempotent while connected; concurrent calls share one attempt.
   * Throws IpcError: `password_required`, `not_found`, or the mapped connection error.
   */
  connect(profileId: string, options: ConnectOptions = {}): Promise<ConnectionStatus> {
    const inFlight = this.pending.get(profileId);
    if (inFlight) return inFlight;
    if (this.isConnected(profileId)) return Promise.resolve(this.getStatus(profileId));
    const attempt = this.doConnect(profileId, options).finally(() => this.pending.delete(profileId));
    this.pending.set(profileId, attempt);
    return attempt;
  }

  private async doConnect(profileId: string, options: ConnectOptions): Promise<ConnectionStatus> {
    const profile = this.deps.profiles.get(profileId);
    if (!profile) throw notFound(profileId);
    // e.g. a production profile whose metadata connection dropped: start from a clean slate.
    if (this.live.has(profileId)) await this.teardown(profileId);
    const password = await this.resolvePassword(profile, options.password);
    if (password === undefined) throw passwordRequired(profile);

    this.setStatus({ profileId, state: 'connecting' });
    const started = Date.now();
    let connection: Connection | undefined;
    try {
      connection = await openTediousConnection(
        buildTediousConfig(profile, password, {
          purpose: 'metadata',
          appName: this.deps.appName,
          workstationId: this.deps.workstationId,
        }),
        (err) => this.deps.log.warn('connections.socket_error', { error: err }),
      );
      const serverInfo = await readServerInfo(connection);
      const live = this.createLive(profile, password, connection);
      this.live.set(profileId, live);
      const warning =
        options.remember && options.password ? await this.rememberPassword(profile, options.password) : undefined;
      this.deps.log.info('connections.connected', {
        profileId,
        environment: profile.environment,
        engineEdition: serverInfo.engineEdition,
        ms: Date.now() - started,
      });
      return this.setStatus({
        profileId,
        state: 'connected',
        serverInfo,
        serverVersion: formatServerVersion(serverInfo),
        connectedAt: new Date().toISOString(),
        ...(warning ? { warning } : {}),
      });
    } catch (err) {
      if (connection && !this.live.has(profileId)) await closeTediousConnection(connection);
      const error = err instanceof IpcError ? err.toAppError() : mapRequestError(err);
      this.deps.log.warn('connections.connect_failed', { profileId, code: error.code, number: error.number });
      this.setStatus({ profileId, state: 'error', error });
      throw err instanceof IpcError ? err : new IpcError(error);
    }
  }

  /** Returns a warning when the password couldn't be saved; the login itself still succeeded. */
  private async rememberPassword(profile: ConnectionProfile, password: string): Promise<AppError | undefined> {
    try {
      await this.deps.credentials.set(profile.id, password);
      if (!profile.rememberPassword) await this.deps.profiles.upsert({ ...profile, rememberPassword: true });
      return undefined;
    } catch (err) {
      const error =
        err instanceof IpcError
          ? err.toAppError()
          : { code: 'internal', kind: 'internal' as const, message: "The password couldn't be saved." };
      this.deps.log.warn('connections.remember_failed', { profileId: profile.id, code: error.code });
      return error;
    }
  }

  private createLive(profile: ConnectionProfile, password: string, connection: Connection): LiveProfile {
    const connections = new Set<Connection>();
    const live: LiveProfile = {
      password,
      connections,
      metadata: new MetadataSession({
        open: () => this.openTracked(profile.id, { purpose: 'metadata' }),
        allowReconnect: () => this.deps.profiles.get(profile.id)?.environment !== 'production',
        onLost: () => {
          this.deps.log.warn('connections.metadata_lost', { profileId: profile.id });
          this.setStatus({
            ...this.getStatus(profile.id),
            state: 'error',
            error: {
              code: 'connection_lost',
              kind: 'connection',
              message: 'The connection was lost. Reconnect to continue.',
            },
          });
        },
        closedError: () => this.notConnectedError(profile.id),
      }),
    };
    this.track(live, connection);
    live.metadata.adopt(connection);
    return live;
  }

  private track(live: LiveProfile, connection: Connection): void {
    live.connections.add(connection);
    connection.once('end', () => live.connections.delete(connection));
  }

  private notConnectedError(profileId: string): AppError {
    const name = this.deps.profiles.get(profileId)?.name ?? 'This connection';
    return { code: 'not_connected', kind: 'connection', message: `${name} is not connected.` };
  }

  /**
   * Closes EVERYTHING for the profile: runs onDisconnect listeners (feature sessions), closes the
   * metadata connection and any remaining connection opened through openConnection(), then
   * forgets the in-memory password. Connections are closed without COMMIT, so SQL Server rolls
   * back any open transaction.
   */
  async disconnect(profileId: string): Promise<ConnectionStatus> {
    const inFlight = this.pending.get(profileId);
    if (inFlight) await inFlight.catch(() => undefined);
    await this.teardown(profileId);
    return this.setStatus({ profileId, state: 'disconnected' });
  }

  private async teardown(profileId: string): Promise<void> {
    const live = this.live.get(profileId);
    this.live.delete(profileId);
    if (live) {
      const listeners = [...(this.disconnectListeners.get(profileId) ?? [])];
      const results = await Promise.allSettled(listeners.map(async (listener) => listener()));
      for (const r of results) {
        if (r.status === 'rejected') this.deps.log.error('connections.disconnect_listener_failed', { error: r.reason });
      }
      await live.metadata.close();
      await Promise.all([...live.connections].map((c) => closeTediousConnection(c)));
      live.password = '';
      this.deps.log.info('connections.disconnected', { profileId, listeners: results.length });
    }
  }

  async disconnectAll(): Promise<void> {
    const ids = new Set([...this.live.keys(), ...this.pending.keys()]);
    await Promise.allSettled([...ids].map((id) => this.disconnect(id)));
  }

  // ---- connections for other features ------------------------------------------------------

  private async openTracked(profileId: string, options: OpenConnectionOptions): Promise<Connection> {
    const profile = this.deps.profiles.get(profileId);
    const live = this.live.get(profileId);
    if (!profile) throw notFound(profileId);
    if (!live) throw new IpcError(this.notConnectedError(profileId));
    const connection = await openTediousConnection(
      buildTediousConfig(profile, live.password, {
        purpose: options.purpose,
        database: options.database,
        appName: options.appName ?? this.deps.appName,
        workstationId: this.deps.workstationId,
      }),
      (err) => this.deps.log.warn('connections.socket_error', { profileId, error: err }),
    );
    // The profile may have been disconnected while we were logging in.
    if (this.live.get(profileId) !== live) {
      await closeTediousConnection(connection);
      throw new IpcError(this.notConnectedError(profileId));
    }
    this.track(live, connection);
    return connection;
  }

  /**
   * Opens a NEW dedicated tedious connection for a connected profile (e.g. one per query tab).
   * The caller owns it (close it when the tab closes); the manager also closes it on disconnect.
   * Throws IpcError `not_connected` if the profile isn't connected, or a mapped connection error.
   */
  openConnection(profileId: string, options: OpenConnectionOptions): Promise<Connection> {
    return this.openTracked(profileId, options);
  }

  /**
   * Runs a catalog query on the profile's serial metadata connection. Rows are plain objects keyed
   * by column name; `params` become typed sp_executesql parameters (@name). Throws IpcError with a
   * mapped AppError (`permission_denied`, `sql_error`, `timeout`, `connection_lost`, `not_connected`).
   */
  runMetadataQuery<T = Record<string, unknown>>(
    profileId: string,
    sql: string,
    params?: SqlParams,
    options?: MetadataQueryOptions,
  ): Promise<T[]> {
    const live = this.live.get(profileId);
    if (!live) return Promise.reject(new IpcError(this.notConnectedError(profileId)));
    return live.metadata.run<T>(sql, params, options);
  }

  // ---- test (never persists) ----------------------------------------------------------------

  /**
   * Logs in with an unsaved profile, reads server properties and closes the connection. Never
   * stores anything. Connection failures are returned in the result, not thrown.
   */
  async testConnection(profile: ConnectionProfile, password: string): Promise<ConnectionTestResult> {
    const started = Date.now();
    let connection: Connection | undefined;
    try {
      connection = await openTediousConnection(
        buildTediousConfig(profile, password, {
          purpose: 'test',
          appName: this.deps.appName,
          workstationId: this.deps.workstationId,
        }),
      );
      const serverInfo = await readServerInfo(connection);
      return { ok: true, serverInfo, serverVersion: formatServerVersion(serverInfo), durationMs: Date.now() - started };
    } catch (err) {
      const error = err instanceof IpcError ? err.toAppError() : mapRequestError(err);
      this.deps.log.info('connections.test_failed', { code: error.code, number: error.number });
      return { ok: false, error, durationMs: Date.now() - started };
    } finally {
      if (connection) await closeTediousConnection(connection);
    }
  }

  /** Password for a test of an existing profile: in-session first, then saved. */
  async passwordForTest(profileId: string): Promise<string | undefined> {
    return this.live.get(profileId)?.password ?? (await this.deps.credentials.get(profileId));
  }
}
