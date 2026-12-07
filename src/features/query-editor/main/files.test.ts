import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FileAllowlist, decodeSqlText, readSqlFile, suggestedFileName, writeTextAtomic } from './files';

describe('FileAllowlist', () => {
  it('only allows dialog-chosen absolute paths, normalising traversal', () => {
    const list = new FileAllowlist(['/Users/me/q.sql']);
    expect(list.has('/Users/me/q.sql')).toBe(true);
    expect(list.has('/Users/me/sub/../q.sql')).toBe(true);
    expect(list.has('/Users/me/other.sql')).toBe(false);
    expect(list.has('q.sql')).toBe(false);
    expect(list.has('/Users/me/q.sql\0.txt')).toBe(false);
    expect(() => list.require('/etc/hosts')).toThrow(expect.objectContaining({ code: 'file_not_allowed' }));
  });

  it('ignores relative paths and keeps the most recent entries within the limit', () => {
    const list = new FileAllowlist([], 2);
    list.add('relative.sql');
    list.add('/a.sql');
    list.add('/b.sql');
    list.add('/a.sql');
    list.add('/c.sql');
    expect(list.toJSON()).toEqual(['/a.sql', '/c.sql']);
  });
});

describe('decodeSqlText', () => {
  const text = "SELECT N'é' -- ü";
  it('strips a UTF-8 BOM and decodes UTF-16 by BOM', () => {
    const utf8 = new TextEncoder().encode(text);
    expect(decodeSqlText(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]))).toBe(text);
    expect(decodeSqlText(utf8)).toBe(text);
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
    expect(decodeSqlText(le)).toBe(text);
    const be = Buffer.from(text, 'utf16le').swap16();
    expect(decodeSqlText(Buffer.concat([Buffer.from([0xfe, 0xff]), be]))).toBe(text);
  });

  it('rejects bytes that are not valid UTF-8', () => {
    expect(() => decodeSqlText(new Uint8Array([0x53, 0xff, 0x51]))).toThrow(
      expect.objectContaining({ code: 'file_encoding' }),
    );
  });
});

describe('suggestedFileName', () => {
  it('adds .sql and strips separators', () => {
    expect(suggestedFileName('Query 1')).toBe('Query 1.sql');
    expect(suggestedFileName('a/b:c.SQL')).toBe('a-b-c.SQL');
    expect(suggestedFileName(undefined)).toBe('Query.sql');
  });
});

describe('writeTextAtomic / readSqlFile', () => {
  const root = resolve('artifacts/verification/tmp');
  let dir: string;
  beforeAll(async () => {
    await mkdir(root, { recursive: true });
    dir = await mkdtemp(join(root, 'qe-files-'));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('replaces the file contents without leaving temp files and round-trips', async () => {
    const path = join(dir, 'q.sql');
    await writeFile(path, 'old');
    await writeTextAtomic(path, 'SELECT 1;\nGO\n');
    expect(await readFile(path, 'utf8')).toBe('SELECT 1;\nGO\n');
    expect(await readdir(dir)).toEqual(['q.sql']);
    expect(await readSqlFile(path)).toEqual({ path, name: 'q.sql', text: 'SELECT 1;\nGO\n' });
  });
});
