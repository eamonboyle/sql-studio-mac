import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createJsonStorage, type JsonStorage } from './storage';

let dir: string;
let storage: JsonStorage;
const issues: string[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sqlstudio-storage-'));
  issues.length = 0;
  storage = createJsonStorage(dir, (event) => issues.push(event));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const fallback = () => ({ n: 0 });

describe('json storage', () => {
  it('returns the fallback for a missing file', async () => {
    const r = await storage.readJson('a.json', { version: 1, fallback });
    expect(r).toEqual({ data: { n: 0 }, source: 'fallback', reason: 'missing' });
  });

  it('writes a versioned envelope and reads it back', async () => {
    await storage.writeJsonAtomic('a.json', { n: 1 }, 3);
    const raw = JSON.parse(await readFile(join(dir, 'a.json'), 'utf8'));
    expect(raw).toEqual({ version: 3, data: { n: 1 } });
    const r = await storage.readJson('a.json', { version: 3, fallback });
    expect(r).toEqual({ data: { n: 1 }, source: 'file' });
  });

  it('leaves no temp files behind and serialises concurrent writes (last write wins)', async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => storage.writeJsonAtomic('a.json', { n: i }, 1)));
    expect(await readdir(dir)).toEqual(['a.json']);
    expect((await storage.readJson('a.json', { version: 1, fallback })).data).toEqual({ n: 19 });
  });

  it('reports a failed write only to its caller and allows a subsequent write', async () => {
    await writeFile(join(dir, 'blocked'), 'not a directory');
    await expect(storage.writeJsonAtomic('blocked/a.json', {}, 1)).rejects.toThrow();
    await rm(join(dir, 'blocked'));
    await storage.writeJsonAtomic('blocked/a.json', { n: 2 }, 1);
    expect((await storage.readJson('blocked/a.json', { version: 1, fallback })).data).toEqual({ n: 2 });
  });

  it('cleans up a failed serialization without replacing the last saved file', async () => {
    await storage.writeJsonAtomic('a.json', { n: 1 }, 1);
    await expect(storage.writeJsonAtomic('a.json', { n: 2n }, 1)).rejects.toThrow(TypeError);
    expect(await readdir(dir)).toEqual(['a.json']);
    expect((await storage.readJson('a.json', { version: 1, fallback })).data).toEqual({ n: 1 });
  });

  it('moves corrupt files aside and falls back', async () => {
    await writeFile(join(dir, 'a.json'), '{"version":1,"data":');
    const r = await storage.readJson('a.json', { version: 1, fallback });
    expect(r.reason).toBe('corrupt');
    expect((await readdir(dir)).some((f) => f.startsWith('a.json.corrupt-'))).toBe(true);
    expect(issues).toContain('storage.corrupt_file');
  });

  it('passes the stored version to parse (migrations) and rejects invalid data', async () => {
    await storage.writeJsonAtomic('a.json', { count: 5 }, 1);
    const migrated = await storage.readJson('a.json', {
      version: 2,
      fallback,
      parse: (data, v) => (v === 1 ? { n: (data as { count: number }).count } : (data as { n: number })),
    });
    expect(migrated.data).toEqual({ n: 5 });
    const rejected = await storage.readJson('a.json', { version: 2, fallback, parse: () => undefined });
    expect(rejected.reason).toBe('invalid');
  });

  it('does not downgrade data written by a newer version', async () => {
    await storage.writeJsonAtomic('a.json', { n: 9 }, 5);
    const r = await storage.readJson('a.json', { version: 1, fallback });
    expect(r).toMatchObject({ source: 'fallback', reason: 'newer' });
    expect(JSON.parse(await readFile(join(dir, 'a.json'), 'utf8')).version).toBe(5);
  });

  it('refuses paths outside the storage root', async () => {
    await expect(storage.writeJsonAtomic('../evil.json', {}, 1)).rejects.toThrow();
    await expect(storage.readJson('/etc/passwd', { version: 1, fallback })).rejects.toThrow();
  });
});
