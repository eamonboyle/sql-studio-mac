import { describe, expect, it } from 'vitest';
import { EVENT_CHANNELS, INVOKE_CHANNELS } from './channels';
import type { AnyEventContract, AnyInvokeContract } from './contract';

/** Every contracts.ts module; new features are picked up automatically. */
const modules = import.meta.glob<Record<string, unknown>>(['../../features/*/contracts.ts', '../../app/contracts.ts'], {
  eager: true,
});

function collect() {
  const invokes = new Set<string>();
  const events = new Set<string>();
  for (const mod of Object.values(modules)) {
    for (const value of Object.values(mod)) {
      if (typeof value !== 'object' || value === null || !('kind' in value)) continue;
      const c = value as AnyInvokeContract | AnyEventContract;
      if (c.kind === 'invoke') invokes.add(c.channel);
      else if (c.kind === 'event') events.add(c.channel);
    }
  }
  return { invokes, events };
}

describe('IPC channel allowlist', () => {
  it('matches the declared contracts exactly (no orphans, no missing entries)', () => {
    const { invokes, events } = collect();
    expect([...invokes].sort()).toEqual([...INVOKE_CHANNELS].sort());
    expect([...events].sort()).toEqual([...EVENT_CHANNELS].sort());
  });

  it('has no duplicates and is frozen', () => {
    expect(new Set(INVOKE_CHANNELS).size).toBe(INVOKE_CHANNELS.length);
    expect(new Set(EVENT_CHANNELS).size).toBe(EVENT_CHANNELS.length);
    expect(Object.isFrozen(INVOKE_CHANNELS)).toBe(true);
    expect(Object.isFrozen(EVENT_CHANNELS)).toBe(true);
  });

  it('uses <feature>:<action> names', () => {
    for (const c of [...INVOKE_CHANNELS, ...EVENT_CHANNELS]) expect(c).toMatch(/^[a-z][a-z-]*:[a-zA-Z]+$/);
  });
});
