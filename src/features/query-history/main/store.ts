/**
 * HistoryStore: in-memory list persisted to history.json (versioned, atomic, debounced).
 * Independent of Electron so unit/integration tests drive it with a memory storage.
 * Stores SQL text + metadata only. Never rows. Never logs SQL.
 */
import { randomUUID } from 'node:crypto';
import type { JsonStorage } from '@app/main/storage';
import {
  HISTORY_FILE,
  HISTORY_VERSION,
  HistoryFileSchema,
  MAX_HISTORY_SQL_BYTES,
  type HistoryEntry,
  type HistoryFacets,
  type HistoryListInput,
  type HistoryListResult,
  type HistoryStatus,
} from '../contracts';

export interface HistoryRecordInput {
  sql: string;
  profileId: string;
  database?: string;
  startedAt: number;
  durationMs: number;
  status: HistoryStatus;
  rowsAffected?: number;
}

export interface HistoryPolicy {
  /** settings.historyEnabled */
  enabled: boolean;
  /** settings.historyLimit */
  limit: number;
}

export interface HistoryStoreDeps {
  storage: JsonStorage;
  /** Read at record time so toggles apply immediately. */
  getPolicy(): Promise<HistoryPolicy>;
  /** The profile's name and per-profile historyEnabled; undefined when the profile no longer exists. */
  getProfile(profileId: string): { name: string; historyEnabled: boolean } | undefined;
  log?: (event: string, meta: Record<string, unknown>) => void;
  /** Minimum time between disk writes. */
  debounceMs?: number;
  onChange?: (total: number) => void;
}

export type RecordOutcome = 'recorded' | 'disabled' | 'profile_opt_out' | 'too_large' | 'empty';

export class HistoryStore {
  private entries: HistoryEntry[] = []; // oldest first
  private cachedFacets?: HistoryFacets;
  private filtered?: { key: string; entries: HistoryEntry[] };
  private loaded?: Promise<void>;
  private pendingWrite?: Promise<void>;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private dirty = false;
  private lastWrite = 0;
  /** Statements skipped because they exceeded MAX_HISTORY_SQL_BYTES (this run). */
  skippedTooLarge = 0;

  constructor(private readonly deps: HistoryStoreDeps) {}

  private load(): Promise<void> {
    this.loaded ??= this.deps.storage
      .readJson(HISTORY_FILE, {
        version: HISTORY_VERSION,
        fallback: () => [] as HistoryEntry[],
        parse: (data) => {
          const parsed = HistoryFileSchema.safeParse(data);
          return parsed.success ? parsed.data.entries : undefined;
        },
      })
      .then((r) => {
        this.entries = r.data;
      });
    return this.loaded;
  }

  async record(input: HistoryRecordInput): Promise<RecordOutcome> {
    const policy = await this.deps.getPolicy();
    if (!policy.enabled) return 'disabled';
    const profile = this.deps.getProfile(input.profileId);
    if (!profile?.historyEnabled) return 'profile_opt_out';
    if (input.sql.trim() === '') return 'empty';
    if (Buffer.byteLength(input.sql, 'utf8') > MAX_HISTORY_SQL_BYTES) {
      this.skippedTooLarge += 1;
      this.deps.log?.('history.skipped_too_large', { total: this.skippedTooLarge });
      return 'too_large';
    }
    await this.load();
    this.entries.push({
      id: randomUUID(),
      sql: input.sql,
      profileId: input.profileId,
      profileName: profile.name,
      ...(input.database ? { database: input.database } : {}),
      executedAt: new Date(input.startedAt).toISOString(),
      durationMs: Math.max(0, Math.round(input.durationMs)),
      status: input.status,
      ...(input.rowsAffected !== undefined ? { rowsAffected: input.rowsAffected } : {}),
    });
    const excess = this.entries.length - policy.limit;
    if (excess > 0) this.entries.splice(0, excess);
    this.changed();
    return 'recorded';
  }

  async list(input: HistoryListInput): Promise<HistoryListResult> {
    await this.load();
    const needle = input.query?.trim().toLowerCase();
    const { profileId, database, status } = input;
    let matches = this.entries;
    if (needle || profileId || database || status) {
      const key = JSON.stringify([needle, profileId, database, status]);
      if (this.filtered?.key !== key) {
        const entries = this.entries.filter(
          (e) =>
            (!profileId || e.profileId === profileId) &&
            (!database || e.database === database) &&
            (!status || e.status === status) &&
            (!needle || e.sql.toLowerCase().includes(needle)),
        );
        this.filtered = { key, entries };
      }
      matches = this.filtered.entries;
    }
    const end = Math.max(0, matches.length - (input.offset ?? 0));
    this.cachedFacets ??= this.facets();
    return {
      entries: matches.slice(Math.max(0, end - input.limit), end).reverse(),
      total: matches.length,
      facets: this.cachedFacets,
    };
  }

  private facets(): HistoryFacets {
    const profiles = new Map<string, string>();
    const databases = new Set<string>();
    // Newest name wins when a profile was renamed.
    for (const e of this.entries) {
      profiles.set(e.profileId, e.profileName);
      if (e.database) databases.add(e.database);
    }
    return {
      profiles: [...profiles].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
      databases: [...databases].sort((a, b) => a.localeCompare(b)),
    };
  }

  async delete(id: string): Promise<void> {
    await this.load();
    const index = this.entries.findIndex((e) => e.id === id);
    if (index < 0) return;
    this.entries.splice(index, 1);
    this.changed();
  }

  async clear(): Promise<void> {
    await this.load();
    this.entries = [];
    this.changed();
  }

  /** Writes any pending change now. Call on quit. */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.loaded;
    if (!this.dirty) return this.pendingWrite;
    this.dirty = false;
    this.lastWrite = Date.now();
    const write = this.deps.storage.writeJsonAtomic(HISTORY_FILE, { entries: this.entries }, HISTORY_VERSION);
    this.pendingWrite = write;
    try {
      await write;
    } catch (error) {
      if (this.pendingWrite === write) this.dirty = true;
      throw error;
    } finally {
      if (this.pendingWrite === write) this.pendingWrite = undefined;
    }
  }

  private changed(): void {
    this.cachedFacets = undefined;
    this.filtered = undefined;
    this.dirty = true;
    this.deps.onChange?.(this.entries.length);
    if (this.timer) return;
    const wait = Math.max(0, (this.deps.debounceMs ?? 1000) - (Date.now() - this.lastWrite));
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush().catch((err: unknown) =>
        this.deps.log?.('history.write_failed', { message: err instanceof Error ? err.message : String(err) }),
      );
    }, wait);
  }
}
