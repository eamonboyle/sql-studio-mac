/**
 * Test doubles for the connections main process (unit + integration tests only; not imported by
 * app code). The memory storage keeps the exact serialised text so tests can assert what would
 * be written to disk.
 */
import type { Envelope, JsonStorage, ReadOptions, ReadResult } from '@app/main/storage';
import type { SecretCipher } from './credentials';

export interface MemoryStorage extends JsonStorage {
  /** File name -> exact JSON text that would have been written. */
  files: Map<string, string>;
}

export function createMemoryStorage(): MemoryStorage {
  const files = new Map<string, string>();
  return {
    root: 'memory:',
    files,
    async readJson<T>(file: string, options: ReadOptions<T>): Promise<ReadResult<T>> {
      const text = files.get(file);
      if (text === undefined) return { data: options.fallback(), source: 'fallback', reason: 'missing' };
      const envelope = JSON.parse(text) as Envelope<unknown>;
      const data = options.parse ? options.parse(envelope.data, envelope.version) : (envelope.data as T);
      if (data === undefined) return { data: options.fallback(), source: 'fallback', reason: 'invalid' };
      return { data, source: 'file' };
    },
    async writeJsonAtomic<T>(file: string, data: T, version: number): Promise<void> {
      files.set(file, `${JSON.stringify({ version, data }, null, 2)}\n`);
    },
    async remove(file: string): Promise<void> {
      files.delete(file);
    },
  };
}

/** Reversible, obviously-not-plaintext cipher (XOR + marker). `available` toggles secure storage. */
export function createFakeCipher(options: { available?: boolean } = {}): SecretCipher & { available: boolean } {
  const key = 0x5a;
  const cipher = {
    available: options.available ?? true,
    async isAvailable() {
      return cipher.available;
    },
    async encrypt(plainText: string) {
      if (!cipher.available) throw new Error('encryption unavailable');
      const bytes = Buffer.from(`fake:${plainText}`, 'utf8');
      return Uint8Array.from(bytes, (b) => b ^ key);
    },
    async decrypt(cipherText: Uint8Array) {
      const text = Buffer.from(Uint8Array.from(cipherText, (b) => b ^ key)).toString('utf8');
      if (!text.startsWith('fake:')) throw new Error('bad ciphertext');
      return { plainText: text.slice(5), shouldReEncrypt: false };
    },
  };
  return cipher;
}

export const silentLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
