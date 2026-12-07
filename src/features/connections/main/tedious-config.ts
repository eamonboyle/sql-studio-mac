/**
 * Pure mapping from a ConnectionProfile to a tedious ConnectionConfiguration. No I/O.
 *
 * Date/time: `useUTC: true` (tedious' default, set explicitly). SQL Server date, time, datetime,
 * datetime2 and smalldatetime carry no time zone; with useUTC=true tedious builds a JS Date whose
 * UTC fields equal the stored wall-clock value, so formatting with getUTC*() / toISOString()
 * reproduces it exactly. useUTC=false interprets them in the machine's local zone, which silently
 * shifts values that fall in a DST gap (02:30 on a spring-forward day becomes 03:30) and applies
 * historical LMT offsets to old dates. See README "Date/time values" for the execution notes.
 *
 * Exact values: query connections set `exactValues: true`, an option added by our tedious patch
 * (patches/tedious@20.4.3.patch, ADR 0009): decimal/numeric/money/smallmoney arrive as exact decimal
 * strings and datetimeoffset as 'YYYY-MM-DD HH:MM:SS.fffffff +hh:mm' with its stored offset.
 * Metadata/test connections keep tedious' default decoding.
 */
import type { ConnectionConfiguration } from 'tedious';
import type { ConnectionProfile } from '../contracts';

export const APP_NAME = 'SQL Studio';
/** Per-request timeout for metadata queries we author (catalog reads), independent of the user's query timeout. */
export const METADATA_TIMEOUT_MS = 30_000;
const CANCEL_TIMEOUT_MS = 5_000;

export type ConnectionPurpose = 'metadata' | 'query' | 'test';

export interface TediousConfigOptions {
  purpose: ConnectionPurpose;
  /** Initial database; defaults to the profile's default database (or the login's default). */
  database?: string;
  appName?: string;
  /** Reported as host_name in sys.dm_exec_sessions. Defaults to the OS host name (tedious). */
  workstationId?: string;
}

/** Where tedious will connect: explicit port wins; instance name only when the port is empty. */
export function resolveEndpoint(
  profile: Pick<ConnectionProfile, 'port' | 'instanceName'>,
): { port: number } | { instanceName: string } {
  if (profile.port !== undefined) return { port: profile.port };
  if (profile.instanceName) return { instanceName: profile.instanceName };
  return { port: 1433 };
}

export function buildTediousConfig(
  profile: ConnectionProfile,
  password: string,
  options: TediousConfigOptions,
): ConnectionConfiguration {
  const authentication: ConnectionConfiguration['authentication'] =
    profile.authType === 'ntlm'
      ? { type: 'ntlm', options: { userName: profile.username, password, domain: profile.domain ?? '' } }
      : { type: 'default', options: { userName: profile.username, password } };

  const database = options.database ?? profile.defaultDatabase;
  return {
    server: profile.server,
    authentication,
    options: {
      ...resolveEndpoint(profile),
      ...(database ? { database } : {}),
      encrypt: profile.encrypt,
      trustServerCertificate: profile.trustServerCertificate,
      connectTimeout: profile.connectTimeoutMs,
      // tedious: 0 = no timeout. Metadata requests set their own per-request timeout.
      requestTimeout: options.purpose === 'query' ? profile.queryTimeoutMs : METADATA_TIMEOUT_MS,
      cancelTimeout: CANCEL_TIMEOUT_MS,
      appName: options.appName ?? APP_NAME,
      ...(options.workstationId ? { workstationId: options.workstationId } : {}),
      useUTC: true,
      exactValues: options.purpose === 'query',
      useColumnNames: false,
      rowCollectionOnRequestCompletion: false,
      rowCollectionOnDone: false,
      // Never silently commit: a closed connection with an open transaction is rolled back by the server.
      abortTransactionOnError: false,
    },
  };
}
