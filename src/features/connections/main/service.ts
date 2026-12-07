/**
 * Profile CRUD that coordinates the profile store, saved credentials and live connections.
 * Backs the `connections:*` IPC handlers. Views never contain a password.
 */
import { randomUUID } from 'node:crypto';
import { ZodError } from 'zod';
import { IpcError } from '@shared/ipc/errors';
import type {
  ConnectionProfile,
  ConnectionProfileDraft,
  ConnectionProfileView,
  ConnectionTestResult,
} from '../contracts';
import type { CredentialStore } from './credentials';
import type { ConnectionManager, ManagerLogger } from './manager';
import { copyName, normalizeDraft, type ProfileStore } from './profiles';

/** Fields that change how we log in; editing one of them disconnects a live profile. */
const CONNECTION_FIELDS = [
  'server',
  'port',
  'instanceName',
  'authType',
  'domain',
  'username',
  'defaultDatabase',
  'encrypt',
  'trustServerCertificate',
] as const satisfies readonly (keyof ConnectionProfile)[];

/** Where the password is sent. A saved password is never reused for a different target. */
const TARGET_FIELDS = [
  'server',
  'port',
  'instanceName',
  'authType',
  'domain',
  'username',
] as const satisfies readonly (keyof ConnectionProfile)[];

export function connectionFieldsChanged(a: ConnectionProfile, b: ConnectionProfile): boolean {
  return CONNECTION_FIELDS.some((key) => a[key] !== b[key]);
}

export function targetChanged(a: ConnectionProfile, b: ConnectionProfile): boolean {
  return TARGET_FIELDS.some((key) => a[key] !== b[key]);
}

/** Encryption turned off or certificate validation turned off (strengthening is fine). */
export function tlsWeakened(a: ConnectionProfile, b: ConnectionProfile): boolean {
  return (a.encrypt && !b.encrypt) || (!a.trustServerCertificate && b.trustServerCertificate);
}

/**
 * A saved password is only reused for the target it was saved for, over TLS at least as strict: otherwise a
 * (compromised) renderer could point the saved secret at another server or downgrade TLS to read it on the wire.
 */
export function savedPasswordInvalidated(saved: ConnectionProfile, next: ConnectionProfile): boolean {
  return targetChanged(saved, next) || tlsWeakened(saved, next);
}

function invalid(err: ZodError): IpcError {
  const first = err.issues[0];
  const where = first && first.path.length > 0 ? `${first.path.join('.')}: ` : '';
  return new IpcError({
    code: 'invalid_input',
    kind: 'validation',
    message: `${where}${first?.message ?? 'Invalid profile.'}`,
  });
}

function notFound(id: string): IpcError {
  return new IpcError({ code: 'not_found', kind: 'validation', message: `Connection profile ${id} doesn't exist.` });
}

export interface ProfilesServiceDeps {
  profiles: ProfileStore;
  credentials: CredentialStore;
  manager: ConnectionManager;
  log: ManagerLogger;
  newId?: () => string;
}

export class ConnectionProfilesService {
  private readonly newId: () => string;

  constructor(private readonly deps: ProfilesServiceDeps) {
    this.newId = deps.newId ?? randomUUID;
  }

  private async toView(profile: ConnectionProfile, saved?: Set<string>): Promise<ConnectionProfileView> {
    const hasSavedPassword = saved ? saved.has(profile.id) : await this.deps.credentials.has(profile.id);
    return { ...profile, hasSavedPassword };
  }

  private normalize(draft: ConnectionProfileDraft): ConnectionProfile {
    try {
      return normalizeDraft(draft, this.newId);
    } catch (err) {
      if (err instanceof ZodError) throw invalid(err);
      throw err;
    }
  }

  async list(): Promise<ConnectionProfileView[]> {
    const saved = await this.deps.credentials.savedIds();
    return Promise.all(this.deps.profiles.list().map((p) => this.toView(p, saved)));
  }

  /**
   * Creates or updates a profile. With rememberPassword, a non-empty `password` is encrypted and
   * saved (throws `secure_storage_unavailable` BEFORE anything is written if encryption is
   * unavailable); an empty one keeps the saved password unless the target (server, port,
   * instance, auth, domain, username) changed or TLS was weakened (encrypt off, trust server certificate on).
   * Without rememberPassword the saved password is deleted.
   */
  async save(draft: ConnectionProfileDraft, password?: string): Promise<ConnectionProfileView> {
    const existing = draft.id ? this.deps.profiles.get(draft.id) : undefined;
    if (draft.id && !existing) throw notFound(draft.id);
    const profile = this.normalize(draft);

    if (profile.rememberPassword && password) await this.deps.credentials.set(profile.id, password);
    else if (!profile.rememberPassword || (existing && savedPasswordInvalidated(existing, profile))) {
      // Never send a saved password to a different server/login than it was saved for, or over weaker TLS.
      await this.deps.credentials.delete(profile.id);
    }

    if (
      existing &&
      connectionFieldsChanged(existing, profile) &&
      this.deps.manager.getStatus(profile.id).state !== 'disconnected'
    ) {
      await this.deps.manager.disconnect(profile.id);
    }
    await this.deps.profiles.upsert(profile);
    this.deps.log.info('connections.saved', {
      profileId: profile.id,
      created: !existing,
      environment: profile.environment,
    });
    return this.toView(profile);
  }

  /** Disconnects (closing every session), deletes the saved password, then the profile. */
  async delete(id: string): Promise<void> {
    if (!this.deps.profiles.get(id)) throw notFound(id);
    await this.deps.manager.disconnect(id);
    await this.deps.credentials.delete(id);
    await this.deps.profiles.remove(id);
    this.deps.log.info('connections.deleted', { profileId: id });
  }

  /**
   * "<name> copy" right after the source. The saved password's ciphertext is copied as-is: it
   * stays encrypted under the same safeStorage key and never passes through plaintext.
   */
  async duplicate(id: string): Promise<ConnectionProfileView> {
    const source = this.deps.profiles.get(id);
    if (!source) throw notFound(id);
    const copy: ConnectionProfile = {
      ...source,
      id: this.newId(),
      name: copyName(
        source.name,
        this.deps.profiles.list().map((p) => p.name),
      ),
    };
    await this.deps.credentials.copy(id, copy.id);
    await this.deps.profiles.insertAfter(id, copy);
    this.deps.log.info('connections.duplicated', { profileId: copy.id });
    return this.toView(copy);
  }

  /** Deletes the saved password and turns off rememberPassword. A live session keeps working until disconnect. */
  async forgetPassword(id: string): Promise<ConnectionProfileView> {
    const profile = this.deps.profiles.get(id);
    if (!profile) throw notFound(id);
    await this.deps.credentials.delete(id);
    const next = profile.rememberPassword
      ? await this.deps.profiles.upsert({ ...profile, rememberPassword: false })
      : profile;
    this.deps.log.info('connections.password_forgotten', { profileId: id });
    return this.toView(next);
  }

  /** Deletes every saved password and turns off rememberPassword everywhere. */
  async forgetAllPasswords(): Promise<ConnectionProfileView[]> {
    for (const profile of this.deps.profiles.list()) {
      await this.deps.credentials.delete(profile.id);
      if (profile.rememberPassword) await this.deps.profiles.upsert({ ...profile, rememberPassword: false });
    }
    this.deps.log.info('connections.all_passwords_forgotten');
    return this.list();
  }

  /** Never persists anything. Uses the typed password, else (useSavedPassword) the session/saved one. */
  async test(
    draft: ConnectionProfileDraft,
    password?: string,
    useSavedPassword?: boolean,
  ): Promise<ConnectionTestResult> {
    const profile = this.normalize(draft);
    let secret = password ? password : undefined;
    const saved = draft.id ? this.deps.profiles.get(draft.id) : undefined;
    if (secret === undefined && useSavedPassword && saved) {
      if (savedPasswordInvalidated(saved, profile)) {
        return {
          ok: false,
          durationMs: 0,
          error: {
            code: 'password_required',
            kind: 'validation',
            message: targetChanged(saved, profile)
              ? 'Enter the password to test a different server or login. The saved one is only used for its own server.'
              : 'Enter the password to test with weaker encryption settings. The saved one is only sent with the saved settings or stricter.',
          },
        };
      }
      secret = await this.deps.manager.passwordForTest(saved.id);
    }
    if (secret === undefined) {
      return {
        ok: false,
        durationMs: 0,
        error: { code: 'password_required', kind: 'validation', message: 'Enter a password to test this connection.' },
      };
    }
    return this.deps.manager.testConnection(profile, secret);
  }
}
