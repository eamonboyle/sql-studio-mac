import { beforeEach, describe, expect, it } from 'vitest';
import { CREDENTIALS_FILE, CredentialStore, SECURE_STORAGE_UNAVAILABLE_MESSAGE } from './credentials';
import { ConnectionManager } from './manager';
import { CONNECTIONS_FILE, ProfileStore } from './profiles';
import { ConnectionProfilesService } from './service';
import { createFakeCipher, createMemoryStorage, silentLogger, type MemoryStorage } from './testing';

const PASSWORD = 'Plain-Text-P@ssw0rd!';
const draft = {
  name: 'Staging',
  server: 'staging.db',
  port: 1433,
  authType: 'sql',
  username: 'app',
  environment: 'staging',
  rememberPassword: true,
} as const;

let storage: MemoryStorage;
let cipher: ReturnType<typeof createFakeCipher>;
let credentials: CredentialStore;
let service: ConnectionProfilesService;
let ids: number;

async function setup(): Promise<void> {
  storage = createMemoryStorage();
  cipher = createFakeCipher();
  credentials = new CredentialStore(storage, cipher);
  const profiles = await ProfileStore.load(storage);
  const manager = new ConnectionManager({ profiles, credentials, log: silentLogger });
  ids = 0;
  service = new ConnectionProfilesService({
    profiles,
    credentials,
    manager,
    log: silentLogger,
    newId: () => `id-${++ids}`,
  });
}

function allFileText(): string {
  return [...storage.files.values()].join('\n');
}

beforeEach(setup);

describe('saved credentials', () => {
  it('stores only ciphertext: neither file contains the plaintext password', async () => {
    const view = await service.save(draft, PASSWORD);
    expect(view.hasSavedPassword).toBe(true);
    expect(view).not.toHaveProperty('password');
    expect(storage.files.has(CREDENTIALS_FILE)).toBe(true);
    expect(allFileText()).not.toContain(PASSWORD);
    expect(allFileText()).not.toContain(Buffer.from(PASSWORD).toString('base64'));
    expect(JSON.parse(storage.files.get(CONNECTIONS_FILE) ?? '{}').data.profiles[0]).not.toHaveProperty('password');
    expect(await credentials.get(view.id)).toBe(PASSWORD);
  });

  it('refuses to save when secure storage is unavailable and writes nothing at all', async () => {
    cipher.available = false;
    await expect(service.save(draft, PASSWORD)).rejects.toMatchObject({
      code: 'secure_storage_unavailable',
      kind: 'validation',
      message: SECURE_STORAGE_UNAVAILABLE_MESSAGE,
    });
    expect(storage.files.size).toBe(0);
    // Without remember password the profile still saves.
    const view = await service.save({ ...draft, rememberPassword: false }, PASSWORD);
    expect(view.hasSavedPassword).toBe(false);
    expect(allFileText()).not.toContain(PASSWORD);
  });

  it('keeps the saved password when an edit leaves the password blank, and drops it when remember is unticked', async () => {
    const created = await service.save(draft, PASSWORD);
    const renamed = await service.save({ ...draft, id: created.id, name: 'Staging EU' });
    expect(renamed).toMatchObject({ name: 'Staging EU', hasSavedPassword: true });
    const unticked = await service.save({ ...draft, id: created.id, rememberPassword: false });
    expect(unticked.hasSavedPassword).toBe(false);
    expect(await credentials.get(created.id)).toBeUndefined();
  });

  it('never reuses a saved password for a different server or login', async () => {
    const created = await service.save(draft, PASSWORD);
    const probe = await service.test({ ...draft, id: created.id, server: 'attacker.example' }, undefined, true);
    expect(probe).toMatchObject({ ok: false, error: { code: 'password_required' } });
    const moved = await service.save({ ...draft, id: created.id, server: 'elsewhere.db' });
    expect(moved.hasSavedPassword).toBe(false);
    expect(await credentials.get(created.id)).toBeUndefined();
    const retyped = await service.save(
      { ...draft, id: created.id, server: 'elsewhere.db', username: 'other' },
      'new-pw',
    );
    expect(retyped.hasSavedPassword).toBe(true);
  });

  it('never reuses a saved password over weaker TLS (encrypt off or trust server certificate on)', async () => {
    const created = await service.save(draft, PASSWORD);
    for (const weaker of [{ encrypt: false }, { trustServerCertificate: true }]) {
      const probe = await service.test({ ...draft, id: created.id, ...weaker }, undefined, true);
      expect(probe).toMatchObject({ ok: false, error: { code: 'password_required' } });
    }
    const downgraded = await service.save({ ...draft, id: created.id, trustServerCertificate: true });
    expect(downgraded.hasSavedPassword).toBe(false);
    expect(await credentials.get(created.id)).toBeUndefined();
    const retyped = await service.save({ ...draft, id: created.id, encrypt: false }, 'new-pw');
    expect(retyped.hasSavedPassword).toBe(true);
  });

  it('keeps a saved password when TLS gets stricter', async () => {
    const created = await service.save({ ...draft, encrypt: false, trustServerCertificate: true }, PASSWORD);
    const stricter = await service.save({ ...draft, id: created.id, encrypt: true, trustServerCertificate: false });
    expect(stricter.hasSavedPassword).toBe(true);
    expect(await credentials.get(created.id)).toBe(PASSWORD);
  });

  it('forgets a saved password and turns remember off', async () => {
    const created = await service.save(draft, PASSWORD);
    const forgotten = await service.forgetPassword(created.id);
    expect(forgotten).toMatchObject({ hasSavedPassword: false, rememberPassword: false });
    expect(JSON.parse(storage.files.get(CREDENTIALS_FILE) ?? '{}').data).toEqual({});
  });

  it('treats undecryptable blobs as not saved', async () => {
    const created = await service.save(draft, PASSWORD);
    const file = JSON.parse(storage.files.get(CREDENTIALS_FILE) ?? '{}');
    file.data[created.id].blob = Buffer.from('garbage').toString('base64');
    storage.files.set(CREDENTIALS_FILE, JSON.stringify(file));
    const fresh = new CredentialStore(storage, cipher);
    expect(await fresh.get(created.id)).toBeUndefined();
  });
});

describe('profile store', () => {
  it('creates, lists, duplicates and deletes profiles', async () => {
    const a = await service.save(draft, PASSWORD);
    const b = await service.save({ ...draft, name: 'Local', environment: 'local', rememberPassword: false });
    const copy = await service.duplicate(a.id);
    expect(copy).toMatchObject({ name: 'Staging copy', hasSavedPassword: true, server: 'staging.db' });
    expect(copy.id).not.toBe(a.id);
    const copy2 = await service.duplicate(a.id);
    expect(copy2.name).toBe('Staging copy 2');
    expect((await service.list()).map((p) => p.name)).toEqual(['Staging', 'Staging copy 2', 'Staging copy', 'Local']);
    expect(await credentials.get(copy.id)).toBe(PASSWORD);

    await service.delete(a.id);
    expect((await service.list()).map((p) => p.id)).toEqual([copy2.id, copy.id, b.id]);
    expect(await credentials.has(a.id)).toBe(false);
    expect(await credentials.has(copy.id)).toBe(true);
  });

  it('persists across reloads and drops invalid entries', async () => {
    const a = await service.save({ ...draft, instanceName: 'SQLEXPRESS', port: undefined }, PASSWORD);
    const file = JSON.parse(storage.files.get(CONNECTIONS_FILE) ?? '{}');
    file.data.profiles.push({ id: 'broken', name: '' });
    storage.files.set(CONNECTIONS_FILE, JSON.stringify(file));
    const reloaded = await ProfileStore.load(storage);
    expect(reloaded.list()).toHaveLength(1);
    expect(reloaded.get(a.id)).toMatchObject({ instanceName: 'SQLEXPRESS', encrypt: true });
    expect(reloaded.get(a.id)?.port).toBeUndefined();
  });

  it('rejects updates to unknown profiles and invalid drafts', async () => {
    await expect(service.save({ ...draft, id: 'missing' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(service.save({ ...draft, authType: 'ntlm' })).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'domain: Enter the Windows domain.',
    });
  });

  it('test() never persists anything and requires a password', async () => {
    const result = await service.test({ ...draft });
    expect(result).toMatchObject({ ok: false, error: { code: 'password_required' } });
    expect(storage.files.size).toBe(0);
  });
});
