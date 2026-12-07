import { describe, expect, it } from 'vitest';
import { ExplorerMetadata, MetadataCache, type MetadataRunner } from './metadata';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('MetadataCache', () => {
  it('shares in-flight loads and does not cache failures', async () => {
    const cache = new MetadataCache();
    let calls = 0;
    const d = deferred<number>();
    const a = cache.get('p', 'db', 'k', () => (calls++, d.promise));
    const b = cache.get('p', 'db', 'k', () => (calls++, d.promise));
    d.resolve(1);
    expect([await a, await b, calls]).toEqual([1, 1, 1]);

    await expect(cache.get('p', 'db', 'bad', () => Promise.reject(new Error('x')))).rejects.toThrow('x');
    await Promise.resolve();
    expect(cache.has('p', 'db', 'bad')).toBe(false);
  });

  it('invalidates one database or the whole profile; a late load never repopulates', async () => {
    const cache = new MetadataCache();
    await cache.get('p', 'a', 'k', async () => 1);
    await cache.get('p', 'b', 'k', async () => 2);
    await cache.get('q', 'a', 'k', async () => 3);
    cache.invalidate('p', 'a');
    expect([cache.has('p', 'a', 'k'), cache.has('p', 'b', 'k'), cache.has('q', 'a', 'k')]).toEqual([false, true, true]);
    cache.invalidate('p');
    expect(cache.size('p')).toBe(0);

    const late = deferred<number>();
    const pending = cache.get('p', 'a', 'k', () => late.promise);
    cache.invalidate('p', 'a');
    late.resolve(9);
    expect(await pending).toBe(9);
    expect(await cache.get('p', 'a', 'k', async () => 10)).toBe(10);
  });
});

describe('ExplorerMetadata', () => {
  it('passes database context and parameters (never names in SQL) and caches per kind', async () => {
    const calls: Array<{ sql: string; params?: unknown; options?: unknown }> = [];
    const runner: MetadataRunner = {
      async runMetadataQuery<T>(_p: string, sql: string, params?: unknown, options?: unknown) {
        calls.push({ sql, params, options });
        return [{ schema: 'dbo', name: 'x]y', objectId: 1, type: 'U ', columnId: 1 }] as T[];
      },
    };
    const meta = new ExplorerMetadata(runner);
    await meta.objects('p', 'my]db', 'tables');
    await meta.objects('p', 'my]db', 'tables');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.options).toEqual({ database: 'my]db' });

    await meta.columns('p', 'my]db', 'we ird', 'x]y');
    expect(calls[1]?.params).toEqual({ qualified: '[we ird].[x]]y]' });
    expect(calls[1]?.sql).not.toContain('x]y');

    await meta.search('p', 'my]db', '50%_off', 10);
    expect(calls[2]?.params).toEqual({ pattern: '%50[%][_]off%', prefix: '50[%][_]off%', text: '50%_off', limit: 11 });

    meta.refresh('p', 'my]db');
    await meta.objects('p', 'my]db', 'tables');
    expect(calls).toHaveLength(4);
  });
});
