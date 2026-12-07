/**
 * SecretCipher backed by Electron safeStorage (macOS: key held in the Keychain).
 * Electron 45 provides async APIs (isAsyncEncryptionAvailable / encryptStringAsync /
 * decryptStringAsync); the sync ones are deprecated. Older runtimes fall back to the sync API.
 */
import { safeStorage } from 'electron';
import type { SecretCipher } from './credentials';

export function createSafeStorageCipher(): SecretCipher {
  const hasAsync = typeof safeStorage.isAsyncEncryptionAvailable === 'function';
  return {
    async isAvailable() {
      try {
        return hasAsync ? await safeStorage.isAsyncEncryptionAvailable() : safeStorage.isEncryptionAvailable();
      } catch {
        return false;
      }
    },
    async encrypt(plainText) {
      return hasAsync ? safeStorage.encryptStringAsync(plainText) : safeStorage.encryptString(plainText);
    },
    async decrypt(cipherText) {
      const buffer = Buffer.from(cipherText);
      if (hasAsync) {
        const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(buffer);
        return { plainText: result, shouldReEncrypt };
      }
      return { plainText: safeStorage.decryptString(buffer), shouldReEncrypt: false };
    },
  };
}
