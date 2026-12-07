/**
 * Saved passwords. credentials.json holds ONLY ciphertext (base64 of the safeStorage output),
 * keyed by profile id. Nothing is ever written when encryption is unavailable; there is no
 * plaintext fallback. Plaintext passwords never leave this module except to the caller that
 * opens a SQL Server connection.
 */
import type { JsonStorage } from '@app/main/storage';
import { IpcError } from '@shared/ipc/errors';

export const CREDENTIALS_FILE = 'credentials.json';
export const CREDENTIALS_VERSION = 1;

/** Encryption backend. Production uses Electron safeStorage (./safe-storage.ts); tests inject a fake. */
export interface SecretCipher {
  isAvailable(): Promise<boolean>;
  encrypt(plainText: string): Promise<Uint8Array>;
  /** `shouldReEncrypt` = the OS key rotated; re-encrypt and store the result. */
  decrypt(cipherText: Uint8Array): Promise<{ plainText: string; shouldReEncrypt: boolean }>;
}

interface StoredCredential {
  /** base64 ciphertext from SecretCipher.encrypt. */
  blob: string;
  updatedAt: string;
}

type CredentialsFile = Record<string, StoredCredential>;

export const SECURE_STORAGE_UNAVAILABLE_MESSAGE =
  "Secure storage is unavailable, so the password can't be saved. You can still connect by entering it each time.";

export function secureStorageUnavailable(): IpcError {
  return new IpcError({
    code: 'secure_storage_unavailable',
    kind: 'validation',
    message: SECURE_STORAGE_UNAVAILABLE_MESSAGE,
  });
}

function parseFile(data: unknown): CredentialsFile | undefined {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return undefined;
  const out: CredentialsFile = {};
  for (const [id, value] of Object.entries(data as Record<string, unknown>)) {
    const v = value as Partial<StoredCredential> | null;
    if (v && typeof v.blob === 'string' && v.blob.length > 0) {
      out[id] = { blob: v.blob, updatedAt: typeof v.updatedAt === 'string' ? v.updatedAt : '' };
    }
  }
  return out;
}

export class CredentialStore {
  private cache: CredentialsFile | undefined;

  constructor(
    private readonly storage: JsonStorage,
    private readonly cipher: SecretCipher,
  ) {}

  private async read(): Promise<CredentialsFile> {
    if (!this.cache) {
      const result = await this.storage.readJson(CREDENTIALS_FILE, {
        version: CREDENTIALS_VERSION,
        fallback: () => ({}),
        parse: parseFile,
      });
      this.cache = result.data;
    }
    return this.cache;
  }

  private async write(next: CredentialsFile): Promise<void> {
    await this.storage.writeJsonAtomic(CREDENTIALS_FILE, next, CREDENTIALS_VERSION);
    this.cache = next;
  }

  isAvailable(): Promise<boolean> {
    return this.cipher.isAvailable();
  }

  async has(profileId: string): Promise<boolean> {
    return Boolean((await this.read())[profileId]);
  }

  async savedIds(): Promise<Set<string>> {
    return new Set(Object.keys(await this.read()));
  }

  /** Encrypts and stores. Throws `secure_storage_unavailable` (and writes nothing) without encryption. */
  async set(profileId: string, password: string): Promise<void> {
    if (!(await this.cipher.isAvailable())) throw secureStorageUnavailable();
    const encrypted = await this.cipher.encrypt(password);
    const blob = Buffer.from(encrypted).toString('base64');
    const current = await this.read();
    await this.write({ ...current, [profileId]: { blob, updatedAt: new Date().toISOString() } });
  }

  /** Decrypts a saved password, or undefined when none is saved / it can't be decrypted. */
  async get(profileId: string): Promise<string | undefined> {
    const entry = (await this.read())[profileId];
    if (!entry) return undefined;
    if (!(await this.cipher.isAvailable())) return undefined;
    try {
      const { plainText, shouldReEncrypt } = await this.cipher.decrypt(Buffer.from(entry.blob, 'base64'));
      if (shouldReEncrypt) await this.set(profileId, plainText).catch(() => undefined);
      return plainText;
    } catch {
      // Key changed (e.g. Keychain item reset): treat as not saved; the user is prompted.
      return undefined;
    }
  }

  /** Copies the ciphertext as-is (same app key), so a duplicated profile keeps its saved password. */
  async copy(fromId: string, toId: string): Promise<boolean> {
    const current = await this.read();
    const entry = current[fromId];
    if (!entry) return false;
    await this.write({ ...current, [toId]: { ...entry, updatedAt: new Date().toISOString() } });
    return true;
  }

  async delete(profileId: string): Promise<boolean> {
    const current = await this.read();
    if (!current[profileId]) return false;
    const { [profileId]: _removed, ...rest } = current;
    await this.write(rest);
    return true;
  }
}
