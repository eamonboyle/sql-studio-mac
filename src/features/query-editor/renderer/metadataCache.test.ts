import { expect, it, vi } from 'vitest';
import { getDatabases, invalidateProfile, peekDatabases } from './metadataCache';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@shared/ipc/renderer/client', () => ({ ipc: { invoke } }));

it('shares an in-flight lookup but never restores stale databases after disconnect', async () => {
  let finish!: (value: { name: string }[]) => void;
  invoke.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  const old = getDatabases('p');
  expect(getDatabases('p')).toBe(old);
  invalidateProfile('p');
  invoke.mockResolvedValueOnce([{ name: 'current' }]);
  const current = await getDatabases('p');
  finish([{ name: 'previous' }]);
  expect(await old).toBeNull();
  expect(peekDatabases('p')).toBe(current);
  expect(invoke).toHaveBeenCalledTimes(2);
});
