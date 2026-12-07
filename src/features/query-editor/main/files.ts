/**
 * SQL file helpers for the query-editor main process: decoding, atomic writes and the allowlist
 * of paths the user chose through a native dialog.
 */
import { randomBytes } from 'node:crypto';
import { open, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';
import { IpcError } from '@shared/ipc/errors';
import { MAX_SQL_FILE_BYTES, type SqlFile } from '../contracts';

/** Most recent dialog-chosen paths remembered (oldest dropped first). */
export const ALLOWLIST_LIMIT = 500;

/**
 * Paths the renderer may read/save without a dialog: only ones the user picked in an open or
 * save dialog. Insertion-ordered; re-adding moves a path to the newest position.
 */
export class FileAllowlist {
  private readonly paths = new Set<string>();

  constructor(
    initial: readonly string[] = [],
    private readonly limit = ALLOWLIST_LIMIT,
  ) {
    for (const p of initial) this.add(p);
  }

  static normalize(path: string): string | undefined {
    if (!isAbsolute(path) || path.includes('\0')) return undefined;
    return normalize(path);
  }

  add(path: string): void {
    const p = FileAllowlist.normalize(path);
    if (!p) return;
    this.paths.delete(p);
    this.paths.add(p);
    while (this.paths.size > this.limit) {
      const oldest = this.paths.values().next().value;
      if (oldest === undefined) break;
      this.paths.delete(oldest);
    }
  }

  has(path: string): boolean {
    const p = FileAllowlist.normalize(path);
    return p !== undefined && this.paths.has(p);
  }

  /** Normalised path when allowed; throws a user-facing error otherwise. */
  require(path: string): string {
    const p = FileAllowlist.normalize(path);
    if (!p || !this.paths.has(p)) {
      throw new IpcError({
        code: 'file_not_allowed',
        kind: 'validation',
        message: 'This file was not chosen in a file dialog. Use Save as to pick a location.',
      });
    }
    return p;
  }

  toJSON(): string[] {
    return [...this.paths];
  }
}

/** Decodes a .sql file: UTF-8 (BOM stripped), or UTF-16 LE/BE when the BOM says so. */
export function decodeSqlText(bytes: Uint8Array): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return utf8(bytes.subarray(3));
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  return utf8(bytes);
}

function utf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new IpcError({
      code: 'file_encoding',
      kind: 'validation',
      message: 'This file is not UTF-8 or UTF-16 text. Convert it to UTF-8 and open it again.',
    });
  }
}

export async function readSqlFile(path: string): Promise<SqlFile> {
  const info = await stat(path);
  if (!info.isFile()) {
    throw new IpcError({ code: 'file_not_found', kind: 'validation', message: 'That path is not a file.' });
  }
  if (info.size > MAX_SQL_FILE_BYTES) {
    throw new IpcError({
      code: 'file_too_large',
      kind: 'validation',
      message: `This file is larger than ${MAX_SQL_FILE_BYTES / 1024 / 1024} MB and can't be opened in the editor.`,
    });
  }
  const handle = await open(path, 'r');
  try {
    const bytes = await handle.readFile();
    return { path, name: basename(path), text: decodeSqlText(bytes) };
  } finally {
    await handle.close();
  }
}

/** Writes UTF-8 (no BOM) next to the target, fsyncs, then renames over it. */
export async function writeTextAtomic(path: string, text: string): Promise<void> {
  const tmp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`);
  let mode: number | undefined;
  try {
    mode = (await stat(path)).mode & 0o777;
  } catch {
    mode = undefined;
  }
  const handle = await open(tmp, 'w', mode ?? 0o644);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } catch (err) {
    await handle.close();
    await rm(tmp, { force: true });
    throw err;
  }
  await handle.close();
  try {
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

/** "Query 1" -> "Query 1.sql"; strips path separators and characters macOS dialogs reject. */
export function suggestedFileName(name: string | undefined): string {
  const base = (name ?? '').replace(/[/\\:\0]/g, '-').trim() || 'Query';
  return /\.sql$/i.test(base) ? base : `${base}.sql`;
}
