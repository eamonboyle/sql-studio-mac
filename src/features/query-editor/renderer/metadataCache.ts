/**
 * Renderer-side cache of explorer metadata used by autocomplete and the database selector.
 * Each (profile, database) snapshot is fetched once and reused; failures are remembered briefly
 * so typing never re-queries. Never connects: callers only fetch for connected profiles.
 */
import { ipc } from '@shared/ipc/renderer/client';
import {
  explorerColumns,
  explorerCompletionItems,
  explorerDatabases,
  type ColumnNode,
  type CompletionItems,
  type DatabaseInfo,
} from '@features/database-explorer/contracts';

const SUCCESS_TTL_MS = 10 * 60_000;
const FAILURE_TTL_MS = 30_000;

interface Entry<T> {
  promise: Promise<T | null>;
  value?: T;
  at: number;
  failed: boolean;
}

const cache = new Map<string, Entry<unknown>>();

function cached<T>(key: string, load: () => Promise<T>): Promise<T | null> {
  const hit = cache.get(key) as Entry<T> | undefined;
  const now = Date.now();
  if (hit && now - hit.at < (hit.failed ? FAILURE_TTL_MS : SUCCESS_TTL_MS)) return hit.promise;
  const entry: Entry<T> = { promise: Promise.resolve(null), at: now, failed: false };
  entry.promise = load().then(
    (value) => {
      if (cache.get(key) !== entry) return null;
      entry.value = value;
      return value;
    },
    () => {
      entry.failed = true;
      return null;
    },
  );
  cache.set(key, entry);
  return entry.promise;
}

const K = (...parts: string[]) => parts.join('\u0000');

export function getDatabases(profileId: string): Promise<DatabaseInfo[] | null> {
  const key = K('db', profileId);
  return cached(key, () => ipc.invoke(explorerDatabases, { profileId }));
}

export function peekDatabases(profileId: string): DatabaseInfo[] | undefined {
  return cache.get(K('db', profileId))?.value as DatabaseInfo[] | undefined;
}

export function getCompletionItems(profileId: string, database: string): Promise<CompletionItems | null> {
  const key = K('items', profileId, database.toLowerCase());
  return cached(key, () => ipc.invoke(explorerCompletionItems, { profileId, database }));
}

export function getColumns(
  profileId: string,
  database: string,
  schema: string,
  name: string,
): Promise<ColumnNode[] | null> {
  const key = K('cols', profileId, database.toLowerCase(), schema.toLowerCase(), name.toLowerCase());
  return cached(key, () => ipc.invoke(explorerColumns, { profileId, database, schema, name }));
}

/** Drops everything cached for a profile (e.g. on disconnect). */
export function invalidateProfile(profileId: string): void {
  for (const key of cache.keys()) if (key.split('\u0000')[1] === profileId) cache.delete(key);
}

/** Drops completion metadata for one database of a profile, or for the whole profile (explorer Refresh). */
export function invalidateDatabase(profileId: string, database?: string): void {
  if (database === undefined) return invalidateProfile(profileId);
  const db = database.toLowerCase();
  for (const key of cache.keys()) {
    const [kind, profile, keyDb] = key.split('\u0000');
    if (profile === profileId && kind !== 'db' && keyDb === db) cache.delete(key);
  }
}
