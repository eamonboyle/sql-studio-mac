import { describe } from 'vitest';
import type { TestEnv } from '../../scripts/db/common';
import { testDbStatus } from './setup';

/** `describe` that skips (with the reason in its title) when no test SQL Server is configured. */
export function describeDb(name: string, fn: () => void): void {
  const status = testDbStatus();
  if (status.ok) describe(name, fn);
  else describe.skip(`${name} (skipped: ${status.reason})`, fn);
}

/** Validated test server settings. Only call inside describeDb. Never log the password. */
export function testServer(): TestEnv {
  const status = testDbStatus();
  if (!status.ok) throw new Error(status.reason);
  return status.env;
}
