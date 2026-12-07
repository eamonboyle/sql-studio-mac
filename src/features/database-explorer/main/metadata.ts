/**
 * Cached catalog metadata for a profile, shared by database-explorer and schema-inspector (main).
 *
 * Cache: profile → database ('' = server scope) → key → promise. In-flight requests are shared;
 * failures are not cached. `invalidate` drops a database (or the whole profile); disconnect clears
 * the profile. A load that finishes after its entry was invalidated is returned to its caller but
 * never re-enters the cache.
 */
import { qualifiedName } from '@shared/sql/identifiers';
import type {
  ChildKind,
  ChildrenResult,
  ColumnNode,
  CompletionItems,
  DatabaseInfo,
  ExplorerObject,
  ObjectKind,
  SearchResult,
} from '../contracts';
import {
  buildCompletionItems,
  COLUMNS_BY_NAME_SQL,
  COLUMNS_SQL,
  COMPLETION_OBJECTS_SQL,
  containsPattern,
  DATABASES_SQL,
  escapeLike,
  INDEXES_SQL,
  KEYS_SQL,
  mapColumn,
  mapDatabase,
  mapIndex,
  mapKey,
  mapObject,
  mapParameter,
  mapSearchHit,
  mapTrigger,
  OBJECTS_SQL,
  PARAMETERS_SQL,
  SEARCH_SQL,
  TRIGGERS_SQL,
} from './catalog';

export type Row = Record<string, unknown>;
export type QueryParams = Readonly<Record<string, string | number | boolean | null>>;

/** The subset of ConnectionManager the metadata service needs (tests can count calls). */
export interface MetadataRunner {
  runMetadataQuery<T = Row>(
    profileId: string,
    sql: string,
    params?: QueryParams,
    options?: { database?: string; timeoutMs?: number },
  ): Promise<T[]>;
}

const SERVER_SCOPE = '';

export class MetadataCache {
  private readonly profiles = new Map<string, Map<string, Map<string, Promise<unknown>>>>();

  get<T>(profileId: string, database: string, key: string, load: () => Promise<T>): Promise<T> {
    let dbs = this.profiles.get(profileId);
    if (!dbs) this.profiles.set(profileId, (dbs = new Map()));
    let entries = dbs.get(database);
    if (!entries) dbs.set(database, (entries = new Map()));
    const hit = entries.get(key) as Promise<T> | undefined;
    if (hit) return hit;
    const bucket = entries;
    const promise = load();
    bucket.set(key, promise);
    promise.catch(() => {
      if (bucket.get(key) === promise) bucket.delete(key);
    });
    return promise;
  }

  has(profileId: string, database: string, key: string): boolean {
    return Boolean(this.profiles.get(profileId)?.get(database)?.has(key));
  }

  /** Drops one database's entries, or everything for the profile when database is undefined. */
  invalidate(profileId: string, database?: string): void {
    if (database === undefined) this.profiles.delete(profileId);
    else this.profiles.get(profileId)?.delete(database);
  }

  clear(profileId: string): void {
    this.profiles.delete(profileId);
  }

  /** Number of cached entries (tests/diagnostics). */
  size(profileId?: string): number {
    let n = 0;
    for (const [id, dbs] of this.profiles) {
      if (profileId !== undefined && id !== profileId) continue;
      for (const entries of dbs.values()) n += entries.size;
    }
    return n;
  }
}

export class ExplorerMetadata {
  readonly cache = new MetadataCache();

  constructor(private readonly runner: MetadataRunner) {}

  /** Uncached catalog query in `database`. */
  query<T = Row>(profileId: string, database: string | undefined, sql: string, params?: QueryParams): Promise<T[]> {
    return this.runner.runMetadataQuery<T>(profileId, sql, params, database ? { database } : undefined);
  }

  /** Cached value for profile + database + key. */
  cached<T>(profileId: string, database: string, key: string, load: () => Promise<T>): Promise<T> {
    return this.cache.get(profileId, database, key, load);
  }

  databases(profileId: string): Promise<DatabaseInfo[]> {
    return this.cached(profileId, SERVER_SCOPE, 'databases', async () =>
      (await this.query(profileId, undefined, DATABASES_SQL)).map(mapDatabase),
    );
  }

  objects(profileId: string, database: string, kind: ObjectKind): Promise<ExplorerObject[]> {
    return this.cached(profileId, database, `objects:${kind}`, async () =>
      (await this.query(profileId, database, OBJECTS_SQL[kind])).map(mapObject),
    );
  }

  children(profileId: string, database: string, objectId: number, kind: ChildKind): Promise<ChildrenResult> {
    return this.cached(profileId, database, `children:${objectId}:${kind}`, async (): Promise<ChildrenResult> => {
      const params = { objectId };
      switch (kind) {
        case 'columns':
          return { kind, items: (await this.query(profileId, database, COLUMNS_SQL, params)).map(mapColumn) };
        case 'keys':
          return { kind, items: (await this.query(profileId, database, KEYS_SQL, params)).map(mapKey) };
        case 'indexes':
          return { kind, items: (await this.query(profileId, database, INDEXES_SQL, params)).map(mapIndex) };
        case 'triggers':
          return { kind, items: (await this.query(profileId, database, TRIGGERS_SQL, params)).map(mapTrigger) };
        case 'parameters':
          return { kind, items: (await this.query(profileId, database, PARAMETERS_SQL, params)).map(mapParameter) };
      }
    });
  }

  search(profileId: string, database: string, text: string, limit: number): Promise<SearchResult> {
    return this.cached(profileId, database, `search:${limit}:${text}`, async () => {
      const rows = await this.query(profileId, database, SEARCH_SQL, {
        pattern: containsPattern(text),
        prefix: `${escapeLike(text)}%`,
        text,
        limit: limit + 1,
      });
      const hits = rows.slice(0, limit).flatMap((r) => mapSearchHit(r) ?? []);
      return { hits, truncated: rows.length > limit };
    });
  }

  completionItems(profileId: string, database: string): Promise<CompletionItems> {
    return this.cached(profileId, database, 'completion', async () => {
      const schemas = await this.query(profileId, database, OBJECTS_SQL.schemas);
      const objects = await this.query(profileId, database, COMPLETION_OBJECTS_SQL);
      return buildCompletionItems(schemas, objects);
    });
  }

  columns(profileId: string, database: string, schema: string, name: string): Promise<ColumnNode[]> {
    const qualified = qualifiedName(schema, name);
    return this.cached(profileId, database, `columns:${qualified}`, async () =>
      (await this.query(profileId, database, COLUMNS_BY_NAME_SQL, { qualified })).map(mapColumn),
    );
  }

  refresh(profileId: string, database?: string): void {
    this.cache.invalidate(profileId, database);
  }

  clearProfile(profileId: string): void {
    this.cache.clear(profileId);
  }
}
