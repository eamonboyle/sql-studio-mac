/**
 * Connection profiles in connections.json (versioned envelope, atomic writes). Never holds a
 * password: saved passwords live in credentials.json (see ./credentials.ts).
 * Loaded once and kept in memory, so `get()` is synchronous for other features.
 */
import { randomUUID } from 'node:crypto';
import type { JsonStorage } from '@app/main/storage';
import {
  ConnectionProfileDraftSchema,
  ConnectionProfileSchema,
  type ConnectionProfile,
  type ConnectionProfileDraft,
} from '../contracts';

export const CONNECTIONS_FILE = 'connections.json';
export const CONNECTIONS_VERSION = 1;

interface ConnectionsFile {
  profiles: ConnectionProfile[];
}

/** Keeps every valid profile; drops (and reports) entries that no longer validate. */
export function parseConnectionsFile(data: unknown, onInvalid?: (index: number) => void): ConnectionsFile | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const raw = (data as { profiles?: unknown }).profiles;
  if (!Array.isArray(raw)) return undefined;
  const profiles: ConnectionProfile[] = [];
  const seen = new Set<string>();
  raw.forEach((entry, index) => {
    const parsed = ConnectionProfileSchema.safeParse(entry);
    if (parsed.success && !seen.has(parsed.data.id)) {
      seen.add(parsed.data.id);
      profiles.push(parsed.data);
    } else onInvalid?.(index);
  });
  return { profiles };
}

/** Validates a draft and applies defaults; assigns a new id when missing. Throws ZodError if invalid. */
export function normalizeDraft(draft: ConnectionProfileDraft, newId: () => string = randomUUID): ConnectionProfile {
  const parsed = ConnectionProfileDraftSchema.parse(draft);
  const profile = ConnectionProfileSchema.parse({ ...parsed, id: parsed.id ?? newId() });
  if (profile.environment !== 'custom') delete profile.environmentColor;
  if (profile.authType !== 'ntlm') delete profile.domain;
  return profile;
}

/** "<name> copy", then "<name> copy 2", ... unique among existing names. */
export function copyName(name: string, existing: Iterable<string>): string {
  const taken = new Set(existing);
  const base = `${name} copy`.slice(0, 120);
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base} ${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export class ProfileStore {
  private profiles: ConnectionProfile[] = [];

  private constructor(private readonly storage: JsonStorage) {}

  static async load(
    storage: JsonStorage,
    onIssue?: (event: string, meta: Record<string, unknown>) => void,
  ): Promise<ProfileStore> {
    const store = new ProfileStore(storage);
    const result = await storage.readJson<ConnectionsFile>(CONNECTIONS_FILE, {
      version: CONNECTIONS_VERSION,
      fallback: () => ({ profiles: [] }),
      parse: (data) => parseConnectionsFile(data, (index) => onIssue?.('connections.invalid_profile', { index })),
    });
    store.profiles = result.data.profiles;
    return store;
  }

  list(): ConnectionProfile[] {
    return [...this.profiles];
  }

  get(id: string): ConnectionProfile | undefined {
    return this.profiles.find((p) => p.id === id);
  }

  private async persist(next: ConnectionProfile[]): Promise<void> {
    await this.storage.writeJsonAtomic<ConnectionsFile>(CONNECTIONS_FILE, { profiles: next }, CONNECTIONS_VERSION);
    this.profiles = next;
  }

  /** Inserts or replaces (by id), keeping list order stable. */
  async upsert(profile: ConnectionProfile): Promise<ConnectionProfile> {
    const index = this.profiles.findIndex((p) => p.id === profile.id);
    const next = [...this.profiles];
    if (index === -1) next.push(profile);
    else next[index] = profile;
    await this.persist(next);
    return profile;
  }

  /** Inserts directly after another profile (used by duplicate). */
  async insertAfter(afterId: string, profile: ConnectionProfile): Promise<ConnectionProfile> {
    const index = this.profiles.findIndex((p) => p.id === afterId);
    const next = [...this.profiles];
    next.splice(index === -1 ? next.length : index + 1, 0, profile);
    await this.persist(next);
    return profile;
  }

  async remove(id: string): Promise<boolean> {
    if (!this.get(id)) return false;
    await this.persist(this.profiles.filter((p) => p.id !== id));
    return true;
  }
}
