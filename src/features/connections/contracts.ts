/**
 * Connections feature contracts. Isomorphic: zod + types only.
 * Passwords are accepted as INPUT only and never appear in any output/view type.
 */
import { z } from 'zod';
import { defineEvent, defineInvoke, output, payload } from '@shared/ipc/contract';
import { EnvironmentKindSchema, HEX_COLOR, type EnvironmentKind } from '@shared/environment';
import type { AppError } from '@shared/types';

export { EnvironmentKindSchema, type EnvironmentKind };

const PasswordSchema = z.string().max(1024);
const IdSchema = z.string().min(1).max(100);
/** Empty / whitespace-only strings become undefined so optional fields round-trip cleanly. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use ${max} characters or fewer.`)
    .transform((v) => (v === '' ? undefined : v))
    .optional();

export const PROFILE_DEFAULTS = Object.freeze({
  port: 1433,
  encrypt: true,
  trustServerCertificate: false,
  connectTimeoutMs: 15_000,
  queryTimeoutMs: 0,
  rememberPassword: false,
  historyEnabled: true,
});

const ServerSchema = z
  .string()
  .trim()
  .min(1, 'Enter a server host name or IP address.')
  .max(253, 'Use 253 characters or fewer.')
  .regex(/^[^\s\\/;]+$/, 'Enter only the host name. Put a named instance under Advanced.');

const ConnectionProfileFields = z.object({
  id: IdSchema,
  name: z.string().trim().min(1, 'Enter a name.').max(128, 'Use 128 characters or fewer.'),
  server: ServerSchema,
  /**
   * TCP port. Omit to resolve `instanceName` through SQL Server Browser (UDP 1434); when both are
   * omitted the default 1433 is used. When both are set, the port wins.
   */
  port: z
    .number()
    .int('Port must be a whole number.')
    .min(1, 'Port must be 1–65535.')
    .max(65535, 'Port must be 1–65535.')
    .optional(),
  instanceName: optionalText(128),
  authType: z.enum(['sql', 'ntlm']),
  /** Windows domain, NTLM only. */
  domain: optionalText(253),
  username: z.string().trim().min(1, 'Enter a username.').max(128, 'Use 128 characters or fewer.'),
  defaultDatabase: optionalText(128),
  encrypt: z.boolean().default(PROFILE_DEFAULTS.encrypt),
  trustServerCertificate: z.boolean().default(PROFILE_DEFAULTS.trustServerCertificate),
  connectTimeoutMs: z
    .number()
    .int()
    .min(1000, 'Connect timeout must be at least 1 second.')
    .max(300_000, 'Connect timeout must be at most 300 seconds.')
    .default(PROFILE_DEFAULTS.connectTimeoutMs),
  /** 0 = no timeout. */
  queryTimeoutMs: z
    .number()
    .int()
    .min(0, 'Query timeout cannot be negative.')
    .max(86_400_000, 'Query timeout must be at most 24 hours.')
    .default(PROFILE_DEFAULTS.queryTimeoutMs),
  environment: EnvironmentKindSchema,
  /** Hex color, only meaningful when environment is 'custom'. */
  environmentColor: z.string().regex(HEX_COLOR, 'Use a hex color like #4fa3d1.').optional(),
  rememberPassword: z.boolean().default(PROFILE_DEFAULTS.rememberPassword),
  historyEnabled: z.boolean().default(PROFILE_DEFAULTS.historyEnabled),
});

function profileRules(p: { authType: 'sql' | 'ntlm'; domain?: string | undefined }, ctx: z.RefinementCtx): void {
  if (p.authType === 'ntlm' && !p.domain) {
    ctx.addIssue({ code: 'custom', path: ['domain'], message: 'Enter the Windows domain.' });
  }
}

export const ConnectionProfileSchema = ConnectionProfileFields.superRefine(profileRules);
export type ConnectionProfile = z.output<typeof ConnectionProfileSchema>;

/**
 * Profile as sent by the dialog: defaults may be omitted, id omitted for new profiles. SSMS-style "host,port" is
 * rejected here (it can never resolve) but not in stored profiles, so an existing one still loads and can be fixed.
 */
export const ConnectionProfileDraftSchema = ConnectionProfileFields.extend({
  id: IdSchema.optional(),
  server: ServerSchema.regex(/^[^,]+$/, 'Enter only the host name. Put the port in the Port field.'),
}).superRefine(profileRules);
export type ConnectionProfileDraft = z.input<typeof ConnectionProfileDraftSchema>;

/** What the renderer sees. Never contains a password. */
export type ConnectionProfileView = ConnectionProfile & { hasSavedPassword: boolean };

export type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error';

/** Read from @@VERSION / SERVERPROPERTY when a profile connects (or is tested). */
export interface ServerInfo {
  /** e.g. 'SQL Server 2025', derived from the major version. */
  productName: string;
  /** SERVERPROPERTY('ProductVersion'), e.g. '17.0.1000.7'. */
  productVersion: string;
  /** SERVERPROPERTY('Edition'), e.g. 'Developer Edition (64-bit)'. */
  edition: string;
  /** SERVERPROPERTY('EngineEdition'): 2 Standard, 3 Enterprise/Developer, 4 Express, 5 Azure SQL DB, 8 Managed Instance... */
  engineEdition: number;
  /** First line of @@VERSION. */
  versionLine: string;
}

export interface ConnectionStatus {
  profileId: string;
  state: ConnectionState;
  /** Short display string, e.g. 'SQL Server 2025 (17.0.1000.7)'. */
  serverVersion?: string;
  serverInfo?: ServerInfo;
  /** ISO timestamp of the last successful connect. */
  connectedAt?: string;
  error?: AppError;
  /** Connected, but something non-fatal failed (e.g. the password couldn't be saved). */
  warning?: AppError;
}

export interface ConnectionTestResult {
  ok: boolean;
  serverVersion?: string;
  serverInfo?: ServerInfo;
  /** Wall time to log in and read server properties. */
  durationMs: number;
  error?: AppError;
}

// ---- pure helpers (isomorphic) ---------------------------------------------------------------

/** 'host:port', 'host\\INSTANCE' or 'host' (default port) for display. Never includes credentials. */
export function profileAddress(p: Pick<ConnectionProfile, 'server' | 'port' | 'instanceName'>): string {
  if (p.port !== undefined) return p.port === 1433 && !p.instanceName ? p.server : `${p.server}:${p.port}`;
  if (p.instanceName) return `${p.server}\\${p.instanceName}`;
  return p.server;
}

const MAJOR_TO_PRODUCT: Record<number, string> = {
  17: 'SQL Server 2025',
  16: 'SQL Server 2022',
  15: 'SQL Server 2019',
  14: 'SQL Server 2017',
  13: 'SQL Server 2016',
  12: 'SQL Server 2014',
  11: 'SQL Server 2012',
};

export function productNameFor(productVersion: string, engineEdition?: number): string {
  if (engineEdition === 5) return 'Azure SQL Database';
  if (engineEdition === 8) return 'Azure SQL Managed Instance';
  const major = Number.parseInt(productVersion.split('.')[0] ?? '', 10);
  return MAJOR_TO_PRODUCT[major] ?? (Number.isFinite(major) ? `SQL Server ${major}.x` : 'SQL Server');
}

export function formatServerVersion(info: Pick<ServerInfo, 'productName' | 'productVersion'>): string {
  return `${info.productName} (${info.productVersion})`;
}

// ---- channels -------------------------------------------------------------------------------

export const connectionsList = defineInvoke('connections:list', z.undefined(), output<ConnectionProfileView[]>());

/**
 * Create (no id) or update a profile. `password` is stored (encrypted) only when
 * `profile.rememberPassword` is true; omitting it on update keeps the saved one. Unticking
 * remember password deletes the saved one.
 */
export const connectionsSave = defineInvoke(
  'connections:save',
  z.object({ profile: ConnectionProfileDraftSchema, password: PasswordSchema.optional() }),
  output<ConnectionProfileView>(),
);

export const connectionsDelete = defineInvoke('connections:delete', z.object({ id: IdSchema }), output<void>());

export const connectionsDuplicate = defineInvoke(
  'connections:duplicate',
  z.object({ id: IdSchema }),
  output<ConnectionProfileView>(),
);

/** Never persists anything; always closes its connection. Connection failures are returned, not thrown. */
export const connectionsTest = defineInvoke(
  'connections:test',
  z.object({
    profile: ConnectionProfileDraftSchema,
    password: PasswordSchema.optional(),
    /** Fall back to the saved / in-session password of `profile.id` when `password` is omitted. */
    useSavedPassword: z.boolean().optional(),
  }),
  output<ConnectionTestResult>(),
);

/**
 * Throws `password_required` (kind 'validation') when no password is available, otherwise the
 * mapped connection error. `remember` saves the given password (encrypted) after a successful login.
 */
export const connectionsConnect = defineInvoke(
  'connections:connect',
  z.object({ id: IdSchema, password: PasswordSchema.optional(), remember: z.boolean().optional() }),
  output<ConnectionStatus>(),
);

export const connectionsDisconnect = defineInvoke(
  'connections:disconnect',
  z.object({ id: IdSchema }),
  output<ConnectionStatus>(),
);

export const connectionsForgetPassword = defineInvoke(
  'connections:forgetPassword',
  z.object({ id: IdSchema }),
  output<ConnectionProfileView>(),
);

/** Deletes every saved password and turns off rememberPassword on all profiles. */
export const connectionsForgetAllPasswords = defineInvoke(
  'connections:forgetAllPasswords',
  z.undefined(),
  output<ConnectionProfileView[]>(),
);

export const connectionsStatuses = defineInvoke('connections:statuses', z.undefined(), output<ConnectionStatus[]>());

export const connectionsStatusChanged = defineEvent('connections:status', payload<ConnectionStatus>());
