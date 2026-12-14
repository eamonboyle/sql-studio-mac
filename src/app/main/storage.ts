/**
 * Versioned JSON persistence under the userData directory.
 *
 * Files are stored as { version, data } envelopes and written atomically (tmp file + fsync +
 * rename), serialised per file. Corrupt files are moved aside (<file>.corrupt-<ts>) and the
 * fallback is returned, so a bad write can never brick the app.
 *
 * Never store passwords here (use safeStorage), and only store SQL text with explicit consent.
 */
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, sep } from 'node:path';
import { randomBytes } from 'node:crypto';

export interface Envelope<T> {
  version: number;
  data: T;
}

export interface ReadOptions<T> {
  /** Current schema version written by this build. */
  version: number;
  /** Returned when the file is missing, corrupt, or cannot be migrated. */
  fallback: () => T;
  /** Validates/normalises stored data. Throw or return undefined to reject. */
  parse?: (data: unknown, storedVersion: number) => T | undefined;
}

export type ReadResult<T> = {
  data: T;
  source: 'file' | 'fallback';
  reason?: 'missing' | 'corrupt' | 'invalid' | 'newer';
};

export interface JsonStorage {
  readonly root: string;
  readJson<T>(file: string, options: ReadOptions<T>): Promise<ReadResult<T>>;
  writeJsonAtomic<T>(file: string, data: T, version: number): Promise<void>;
  remove(file: string): Promise<void>;
}

export function createJsonStorage(
  root: string,
  onIssue?: (event: string, meta: Record<string, unknown>) => void,
): JsonStorage {
  const queues = new Map<string, Promise<void>>();

  const resolvePath = (file: string): string => {
    if (isAbsolute(file) || normalize(file).split(sep).includes('..')) {
      throw new Error(`Storage paths must be relative to userData: ${file}`);
    }
    return join(root, file);
  };

  const enqueue = (path: string, task: () => Promise<void>): Promise<void> => {
    const previous = queues.get(path) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    queues.set(path, next);
    const release = () => {
      if (queues.get(path) === next) queues.delete(path);
    };
    void next.then(release, release);
    return next;
  };

  return {
    root,
    async readJson<T>(file: string, options: ReadOptions<T>): Promise<ReadResult<T>> {
      const path = resolvePath(file);
      await queues.get(path)?.catch(() => undefined);
      let text: string;
      try {
        text = await readFile(path, 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return { data: options.fallback(), source: 'fallback', reason: 'missing' };
        }
        throw err;
      }
      let envelope: Envelope<unknown>;
      try {
        envelope = JSON.parse(text) as Envelope<unknown>;
        if (
          typeof envelope !== 'object' ||
          envelope === null ||
          typeof envelope.version !== 'number' ||
          !('data' in envelope)
        ) {
          throw new Error('not an envelope');
        }
      } catch {
        await moveAside(path);
        onIssue?.('storage.corrupt_file', { file });
        return { data: options.fallback(), source: 'fallback', reason: 'corrupt' };
      }
      if (envelope.version > options.version) {
        onIssue?.('storage.newer_version', { file, stored: envelope.version, current: options.version });
        return { data: options.fallback(), source: 'fallback', reason: 'newer' };
      }
      try {
        const data = options.parse ? options.parse(envelope.data, envelope.version) : (envelope.data as T);
        if (data === undefined) throw new Error('rejected');
        return { data, source: 'file' };
      } catch {
        onIssue?.('storage.invalid_data', { file, stored: envelope.version });
        return { data: options.fallback(), source: 'fallback', reason: 'invalid' };
      }
    },

    async writeJsonAtomic<T>(file: string, data: T, version: number): Promise<void> {
      const path = resolvePath(file);
      return enqueue(path, () => writeJsonAtomic(path, { version, data }));
    },

    async remove(file: string): Promise<void> {
      const path = resolvePath(file);
      return enqueue(path, () => rm(path, { force: true }));
    },
  };
}

/** Atomically writes JSON to an absolute path: write tmp, fsync, rename over the target. */
export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const handle = await open(tmp, 'w', 0o600);
  try {
    try {
      await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

async function moveAside(path: string): Promise<void> {
  try {
    await rename(path, `${path}.corrupt-${Date.now()}`);
  } catch {
    // best effort
  }
}
