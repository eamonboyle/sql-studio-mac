/**
 * Connection dialog form model: string-based form state <-> ConnectionProfileDraft, with zod
 * validation mapped to per-field messages. Pure; no React.
 */
import { HEX_COLOR } from '@shared/environment';
import {
  ConnectionProfileDraftSchema,
  PROFILE_DEFAULTS,
  type ConnectionProfileDraft,
  type ConnectionProfileView,
  type EnvironmentKind,
} from '../contracts';

export interface ConnectionForm {
  name: string;
  environment: EnvironmentKind;
  environmentColor: string;
  server: string;
  port: string;
  authType: 'sql' | 'ntlm';
  domain: string;
  username: string;
  password: string;
  rememberPassword: boolean;
  defaultDatabase: string;
  instanceName: string;
  encrypt: boolean;
  trustServerCertificate: boolean;
  connectTimeoutSec: string;
  queryTimeoutSec: string;
  historyEnabled: boolean;
}

export type FormField = keyof ConnectionForm;
export type FormErrors = Partial<Record<FormField, string>>;

/** Fields that live in the collapsed "Advanced" section. */
export const ADVANCED_FIELDS: readonly FormField[] = [
  'instanceName',
  'encrypt',
  'trustServerCertificate',
  'connectTimeoutSec',
  'queryTimeoutSec',
  'historyEnabled',
];

export const DEFAULT_CUSTOM_COLOR = '#4fa3d1';

/** A blank form. Timeouts default to the Settings values (SQL > default timeouts) for new profiles. */
export function emptyForm(defaults: { connectTimeoutMs?: number; queryTimeoutMs?: number } = {}): ConnectionForm {
  return {
    name: '',
    environment: 'local',
    environmentColor: DEFAULT_CUSTOM_COLOR,
    server: '',
    port: String(PROFILE_DEFAULTS.port),
    authType: 'sql',
    domain: '',
    username: '',
    password: '',
    // Passwords are only persisted when the user explicitly asks.
    rememberPassword: false,
    defaultDatabase: '',
    instanceName: '',
    encrypt: PROFILE_DEFAULTS.encrypt,
    trustServerCertificate: PROFILE_DEFAULTS.trustServerCertificate,
    connectTimeoutSec: String((defaults.connectTimeoutMs ?? PROFILE_DEFAULTS.connectTimeoutMs) / 1000),
    queryTimeoutSec: String((defaults.queryTimeoutMs ?? PROFILE_DEFAULTS.queryTimeoutMs) / 1000),
    historyEnabled: PROFILE_DEFAULTS.historyEnabled,
  };
}

export function formFromProfile(p: ConnectionProfileView): ConnectionForm {
  return {
    name: p.name,
    environment: p.environment,
    environmentColor: p.environmentColor ?? DEFAULT_CUSTOM_COLOR,
    server: p.server,
    port: p.port === undefined ? '' : String(p.port),
    authType: p.authType,
    domain: p.domain ?? '',
    username: p.username,
    password: '',
    rememberPassword: p.rememberPassword,
    defaultDatabase: p.defaultDatabase ?? '',
    instanceName: p.instanceName ?? '',
    encrypt: p.encrypt,
    trustServerCertificate: p.trustServerCertificate,
    connectTimeoutSec: String(p.connectTimeoutMs / 1000),
    queryTimeoutSec: String(p.queryTimeoutMs / 1000),
    historyEnabled: p.historyEnabled,
  };
}

const FIELD_FOR_PATH: Partial<Record<string, FormField>> = {
  connectTimeoutMs: 'connectTimeoutSec',
  queryTimeoutMs: 'queryTimeoutSec',
};

function parseNumber(text: string): number | undefined | 'invalid' {
  const t = text.trim();
  if (t === '') return undefined;
  if (!/^\d+(\.\d+)?$/.test(t)) return 'invalid';
  return Number(t);
}

export type FormResult = { ok: true; draft: ConnectionProfileDraft } | { ok: false; errors: FormErrors };

/** Validates the form with the shared profile schema and returns a draft or per-field messages. */
export function formToDraft(form: ConnectionForm, id?: string): FormResult {
  const errors: FormErrors = {};
  const port = parseNumber(form.port);
  if (port === 'invalid') errors.port = 'Port must be a whole number.';
  const connectSec = parseNumber(form.connectTimeoutSec);
  if (connectSec === 'invalid' || connectSec === undefined) errors.connectTimeoutSec = 'Enter a number of seconds.';
  const querySec = parseNumber(form.queryTimeoutSec);
  if (querySec === 'invalid') errors.queryTimeoutSec = 'Enter a number of seconds (0 = no timeout).';

  const candidate = {
    ...(id ? { id } : {}),
    name: form.name,
    server: form.server,
    port: typeof port === 'number' ? port : undefined,
    instanceName: form.instanceName,
    authType: form.authType,
    domain: form.authType === 'ntlm' ? form.domain : undefined,
    username: form.username,
    defaultDatabase: form.defaultDatabase,
    encrypt: form.encrypt,
    trustServerCertificate: form.trustServerCertificate,
    connectTimeoutMs:
      typeof connectSec === 'number' ? Math.round(connectSec * 1000) : PROFILE_DEFAULTS.connectTimeoutMs,
    queryTimeoutMs: typeof querySec === 'number' ? Math.round(querySec * 1000) : PROFILE_DEFAULTS.queryTimeoutMs,
    environment: form.environment,
    environmentColor:
      form.environment === 'custom' && HEX_COLOR.test(form.environmentColor) ? form.environmentColor : undefined,
    rememberPassword: form.rememberPassword,
    historyEnabled: form.historyEnabled,
  } satisfies ConnectionProfileDraft;

  const parsed = ConnectionProfileDraftSchema.safeParse(candidate);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? '');
      const field = FIELD_FOR_PATH[key] ?? (key as FormField);
      errors[field] ??= issue.message;
    }
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, draft: candidate };
}
