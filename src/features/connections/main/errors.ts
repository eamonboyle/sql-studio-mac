/**
 * Maps tedious connection/request errors to user-facing AppErrors. Pure (no I/O).
 * Messages never include passwords; tedious error messages only carry host/port/server text.
 */
import type { AppError } from '@shared/types';
import { IpcError } from '@shared/ipc/errors';

/** An ERROR token the server sent during login (captured from tedious' 'errorMessage' event). */
export interface ServerMessage {
  number: number;
  state?: number;
  class?: number;
  message: string;
}

export interface ConnectErrorContext {
  server: string;
  port?: number;
  instanceName?: string;
  username?: string;
  connectTimeoutMs?: number;
  serverMessages?: readonly ServerMessage[];
}

type ErrorLike = Error & {
  code?: unknown;
  number?: unknown;
  state?: unknown;
  class?: unknown;
  lineNumber?: unknown;
  cause?: unknown;
  errors?: unknown;
};

const CERT_CODE = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|ERR_TLS_CERT/;
const LOGIN_FAILED = 18456;
const CANNOT_OPEN_DATABASE = 4060;
/** Permission errors: SELECT/EXECUTE denied, VIEW DEFINITION, db access, server permission, CREATE denied. */
const PERMISSION_NUMBERS = new Set([229, 230, 262, 297, 300, 916, 15247]);

function asErrorLike(err: unknown): ErrorLike | undefined {
  return err instanceof Error ? (err as ErrorLike) : undefined;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** All codes found on the error, its cause chain and AggregateError members. */
function collectCodes(err: unknown, depth = 0): string[] {
  const e = asErrorLike(err);
  if (!e || depth > 4) return [];
  const own = str(e.code) ? [str(e.code) as string] : [];
  const nested = Array.isArray(e.errors) ? e.errors.flatMap((x) => collectCodes(x, depth + 1)) : [];
  return [...own, ...collectCodes(e.cause, depth + 1), ...nested];
}

function causeMessage(err: unknown): string | undefined {
  const e = asErrorLike(err);
  const cause = asErrorLike(e?.cause);
  return cause?.message;
}

export function endpointLabel(ctx: Pick<ConnectErrorContext, 'server' | 'port' | 'instanceName'>): string {
  if (ctx.port !== undefined) return `${ctx.server}:${ctx.port}`;
  if (ctx.instanceName) return `${ctx.server}\\${ctx.instanceName}`;
  return `${ctx.server}:1433`;
}

const TRUST_GUIDANCE =
  'Install a certificate the Mac trusts on the server, or turn on “Trust server certificate” under Advanced — only for development servers you trust.';

/** Maps an error from establishing a connection (login) to an AppError (kind 'connection'). */
export function mapConnectError(err: unknown, ctx: ConnectErrorContext): AppError {
  const e = asErrorLike(err);
  const code = str(e?.code);
  const codes = collectCodes(err);
  const where = endpointLabel(ctx);
  const seconds = ctx.connectTimeoutMs ? Math.round(ctx.connectTimeoutMs / 1000) : undefined;
  const messages = ctx.serverMessages ?? [];

  if (code === 'ELOGIN' || messages.length > 0) {
    const db = messages.find((m) => m.number === CANNOT_OPEN_DATABASE);
    if (db) {
      return {
        code: 'database_unavailable',
        kind: 'connection',
        message: `${db.message} Check the default database name and that this login can access it.`,
        number: db.number,
        state: db.state,
        severity: db.class,
      };
    }
    const login = messages.find((m) => m.number === LOGIN_FAILED);
    if (login) {
      const who = ctx.username ? ` for ${ctx.username}` : '';
      return {
        code: 'auth_failed',
        kind: 'connection',
        message: `Login failed${who}. Check the username and password, and that SQL Server authentication is enabled on the server.`,
        number: login.number,
        state: login.state,
        severity: login.class,
      };
    }
    const first = messages[0];
    return {
      code: 'login_failed',
      kind: 'connection',
      message: first?.message ?? e?.message ?? 'Login failed.',
      ...(first ? { number: first.number, state: first.state, severity: first.class } : {}),
    };
  }

  if (codes.some((c) => CERT_CODE.test(c))) {
    const reason = causeMessage(err) ?? 'certificate verification failed';
    return {
      code: 'certificate',
      kind: 'connection',
      message: `The server's TLS certificate isn't trusted (${reason}). ${TRUST_GUIDANCE}`,
    };
  }

  if (code === 'EINSTLOOKUP' || (code === 'ETIMEOUT' && ctx.port === undefined && ctx.instanceName)) {
    return {
      code: 'instance_lookup',
      kind: 'connection',
      message:
        `Couldn't find instance “${ctx.instanceName ?? ''}” on ${ctx.server}. Named instances are resolved by the ` +
        'SQL Server Browser service (UDP 1434), which is often blocked or stopped. Enter the instance’s TCP port instead.',
    };
  }

  if (code === 'ETIMEOUT') {
    return {
      code: 'unreachable',
      kind: 'connection',
      message: `Couldn't reach ${where}${seconds ? ` within ${seconds}s` : ''}. Check the server name, port, firewall and VPN.`,
    };
  }

  if (codes.includes('ENOTFOUND') || codes.includes('EAI_AGAIN')) {
    return {
      code: 'unreachable',
      kind: 'connection',
      message: `Couldn't resolve host “${ctx.server}”. Check the server name and your network or VPN.`,
    };
  }

  if (codes.includes('ECONNREFUSED') || (code === 'ESOCKET' && /Could not connect/i.test(e?.message ?? ''))) {
    return {
      code: 'unreachable',
      kind: 'connection',
      message: `Connection refused by ${where}. Check that SQL Server is running and accepts TCP connections on that port.`,
    };
  }

  if (code === 'ESOCKET' || codes.some((c) => /^E(HOSTUNREACH|NETUNREACH|CONNRESET|PIPE|TIMEDOUT)$/.test(c))) {
    return {
      code: 'unreachable',
      kind: 'connection',
      message: `Couldn't connect to ${where}. ${causeMessage(err) ?? e?.message ?? ''}`.trim(),
    };
  }

  if (code === 'EENCRYPT') {
    return { code: 'encryption', kind: 'connection', message: e?.message ?? 'Encryption negotiation failed.' };
  }

  if (code === 'ECLOSE') {
    return { code: 'cancelled', kind: 'cancelled', message: 'The connection attempt was cancelled.' };
  }

  return {
    code: 'connection_failed',
    kind: 'connection',
    message: e?.message ? `Couldn't connect to ${where}: ${e.message}` : `Couldn't connect to ${where}.`,
  };
}

/** Maps an error from running a request on an open connection (metadata queries). */
export function mapRequestError(err: unknown): AppError {
  if (err instanceof IpcError) return err.toAppError();
  const e = asErrorLike(err);
  const code = str(e?.code);
  const number = num(e?.number);
  const state = num(e?.state);
  const severity = num(e?.class);
  const line = num(e?.lineNumber);
  const details = {
    ...(number !== undefined ? { number } : {}),
    ...(state !== undefined ? { state } : {}),
    ...(severity !== undefined ? { severity } : {}),
    ...(line !== undefined ? { line } : {}),
  };

  if (code === 'ETIMEOUT') return { code: 'timeout', kind: 'sql', message: 'The metadata query timed out.' };
  if (code === 'ECANCEL') return { code: 'cancelled', kind: 'cancelled', message: 'The request was cancelled.' };
  if (code === 'ESOCKET' || code === 'ECLOSE' || code === 'EINVALIDSTATE' || code === 'ECONNCLOSED') {
    return { code: 'connection_lost', kind: 'connection', message: 'The connection to the server was lost.' };
  }
  if (number !== undefined && PERMISSION_NUMBERS.has(number)) {
    return { code: 'permission_denied', kind: 'sql', message: e?.message ?? 'Permission denied.', ...details };
  }
  if (number !== undefined) {
    return { code: 'sql_error', kind: 'sql', message: e?.message ?? 'The server returned an error.', ...details };
  }
  return { code: 'internal', kind: 'internal', message: 'The request failed. See the application log for details.' };
}

export function isConnectionLost(err: AppError): boolean {
  return err.code === 'connection_lost';
}

export function toIpcError(error: AppError): IpcError {
  return new IpcError(error);
}
