import { describe, expect, it, vi } from 'vitest';

vi.mock('@shared/ipc/renderer/client', () => ({ ipc: { invoke: vi.fn() }, IpcClientError: class extends Error {} }));
vi.mock('@features/schema-inspector/renderer', () => ({ useInspectorStore: { getState: () => ({}) } }));

const { ipc } = await import('@shared/ipc/renderer/client');
const { explorerRefresh } = await import('../contracts');
const { useExplorerStore } = await import('./explorerStore');
const { loadKey } = await import('./tree');

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe('explorerStore.load', () => {
  it('keeps the post-refresh result when a pre-refresh load finishes late', async () => {
    const request = { type: 'objects', profileId: 'p', database: 'db', kind: 'tables' } as const;
    const before = deferred<unknown>();
    const after = deferred<unknown>();
    const fetches = [before, after];
    vi.mocked(ipc.invoke).mockImplementation(((contract: unknown) =>
      contract === explorerRefresh ? Promise.resolve() : fetches.shift()!.promise) as never);
    const store = useExplorerStore.getState();

    const first = store.load(request);
    await store.refresh('p', 'db');
    const second = store.load(request);
    before.resolve(['stale']);
    await first;
    after.resolve(['fresh']);
    await second;

    expect(useExplorerStore.getState().loads[loadKey(request)]).toEqual({ status: 'loaded', data: ['fresh'] });
  });
});
