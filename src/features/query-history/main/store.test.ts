import { describe, expect, it, vi } from 'vitest';
import { createMemoryStorage } from '@features/connections/main/testing';
import { HISTORY_FILE, MAX_HISTORY_SQL_BYTES } from '../contracts';
import { HistoryStore, type HistoryPolicy, type HistoryRecordInput } from './store';

function setup(initial: Partial<HistoryPolicy> = {}, profileOptIn = true) {
  const storage = createMemoryStorage();
  const policy: HistoryPolicy = { enabled: true, limit: 1000, ...initial };
  const profile = { name: 'Local', historyEnabled: profileOptIn };
  const store = new HistoryStore({
    storage,
    getPolicy: async () => policy,
    getProfile: (id) => (id === 'p1' ? profile : undefined),
    debounceMs: 1000,
  });
  return { storage, policy, profile, store };
}

const rec = (sql: string, extra: Partial<HistoryRecordInput> = {}): HistoryRecordInput => ({
  sql,
  profileId: 'p1',
  database: 'master',
  startedAt: Date.now(),
  durationMs: 12,
  status: 'completed',
  ...extra,
});

describe('HistoryStore', () => {
  it('records nothing when history is disabled in settings', async () => {
    const { store, storage } = setup({ enabled: false });
    expect(await store.record(rec('select 1'))).toBe('disabled');
    await store.flush();
    expect(storage.files.has(HISTORY_FILE)).toBe(false);
    expect((await store.list({ limit: 10 })).total).toBe(0);
  });

  it('honours the per-profile opt-out and unknown profiles', async () => {
    const { store } = setup({}, false);
    expect(await store.record(rec('select 1'))).toBe('profile_opt_out');
    expect(await store.record(rec('select 1', { profileId: 'gone' }))).toBe('profile_opt_out');
    expect((await store.list({ limit: 10 })).total).toBe(0);
  });

  it('applies toggles at record time', async () => {
    const { store, policy } = setup();
    await store.record(rec('select 1'));
    policy.enabled = false;
    await store.record(rec('select 2'));
    expect((await store.list({ limit: 10 })).total).toBe(1);
  });

  it('skips blank and oversized statements', async () => {
    const { store } = setup();
    expect(await store.record(rec('  \n '))).toBe('empty');
    expect(await store.record(rec('x'.repeat(MAX_HISTORY_SQL_BYTES + 1)))).toBe('too_large');
    expect(store.skippedTooLarge).toBe(1);
    expect((await store.list({ limit: 10 })).total).toBe(0);
  });

  it('trims the oldest entries beyond the limit and lists newest first', async () => {
    const { store } = setup({ limit: 3 });
    for (const n of [1, 2, 3, 4, 5]) await store.record(rec(`select ${n}`));
    const { entries, total } = await store.list({ limit: 10 });
    expect(total).toBe(3);
    expect(entries.map((e) => e.sql)).toEqual(['select 5', 'select 4', 'select 3']);
  });

  it('filters by substring (case-insensitive), connection, database and status, with paging', async () => {
    const { store } = setup();
    await store.record(rec('SELECT * FROM Orders'));
    await store.record(rec('select 1', { database: 'tempdb', status: 'failed' }));
    await store.record(rec('select 2', { status: 'cancelled' }));
    expect((await store.list({ limit: 10, query: 'orders' })).total).toBe(1);
    expect((await store.list({ limit: 10, database: 'tempdb' })).entries.map((e) => e.sql)).toEqual(['select 1']);
    expect((await store.list({ limit: 10, status: 'cancelled' })).total).toBe(1);
    expect((await store.list({ limit: 10, profileId: 'nope' })).total).toBe(0);
    const page = await store.list({ limit: 1, offset: 1 });
    expect(page.total).toBe(3);
    expect(page.entries[0]?.sql).toBe('select 1');
    expect(page.facets).toEqual({ profiles: [{ id: 'p1', name: 'Local' }], databases: ['master', 'tempdb'] });
  });

  it('deletes one entry and clears all', async () => {
    const { store } = setup();
    await store.record(rec('select 1'));
    await store.record(rec('select 2'));
    const [first] = (await store.list({ limit: 10 })).entries;
    await store.delete(first!.id);
    expect((await store.list({ limit: 10 })).entries.map((e) => e.sql)).toEqual(['select 1']);
    await store.clear();
    expect((await store.list({ limit: 10 })).total).toBe(0);
  });

  it('refreshes paged matches and filter choices after trimming, deleting and clearing', async () => {
    const { store, profile } = setup({ limit: 2 });
    const input = { query: 'select', limit: 1 };
    await store.record(rec('select 1', { database: 'old' }));
    await store.record(rec('select 2'));
    expect((await store.list({ ...input, offset: 1 })).entries[0]?.sql).toBe('select 1');
    profile.name = 'Renamed';
    await store.record(rec('select 3'));
    const first = await store.list(input);
    expect(first.entries[0]?.sql).toBe('select 3');
    expect(first.facets).toEqual({ profiles: [{ id: 'p1', name: 'Renamed' }], databases: ['master'] });
    await store.delete(first.entries[0]!.id);
    expect(await store.list({ ...input, offset: 2 })).toMatchObject({ entries: [], total: 1 });
    await store.clear();
    expect(await store.list(input)).toEqual({ entries: [], total: 0, facets: { profiles: [], databases: [] } });
  });

  it('retries a failed history save on the next flush', async () => {
    const { store, storage } = setup();
    vi.spyOn(storage, 'writeJsonAtomic').mockRejectedValueOnce(new Error('disk full'));
    await store.record(rec('select 1'));
    await expect(store.flush()).rejects.toThrow('disk full');
    await store.flush();
    expect(storage.files.get(HISTORY_FILE)).toContain('select 1');
  });

  it('waits for an in-flight save when flushing again on quit', async () => {
    const { store, storage } = setup();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const write = vi.spyOn(storage, 'writeJsonAtomic').mockReturnValueOnce(pending);
    await store.record(rec('select 1'));
    const saving = store.flush();
    const quitting = store.flush();
    const finished = vi.fn();
    void quitting.then(finished);
    await new Promise((resolve) => setImmediate(resolve));
    expect(finished).not.toHaveBeenCalled();
    finish();
    await Promise.all([saving, quitting]);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('debounces writes to at most one per second and flushes on demand', async () => {
    vi.useFakeTimers();
    try {
      const { store, storage } = setup();
      const write = vi.spyOn(storage, 'writeJsonAtomic');
      await store.record(rec('select 1'));
      await store.record(rec('select 2'));
      expect(write).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(write).toHaveBeenCalledTimes(1);
      await store.record(rec('select 3'));
      await store.flush();
      expect(write).toHaveBeenCalledTimes(2);
      await store.flush();
      expect(write).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reloads persisted entries', async () => {
    const { store, storage } = setup();
    await store.record(rec('select 1'));
    await store.flush();
    const again = new HistoryStore({
      storage,
      getPolicy: async () => ({ enabled: true, limit: 10 }),
      getProfile: () => undefined,
    });
    expect((await again.list({ limit: 10 })).entries.map((e) => e.sql)).toEqual(['select 1']);
  });
});
