/**
 * Integration test setup: loads .env.test.local (never committed) and reports whether a
 * designated test SQL Server is configured. Tests must use `describeDb` (./helpers) so they SKIP
 * with a clear message when it is not.
 *
 * Safety rules are owned by scripts/db (loadTestEnv + guard): only sqlstudio_test* databases,
 * local servers unless SQLSTUDIO_TEST_ALLOW_REMOTE=1, destructive ops only after assertTestDatabase.
 */
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { loadTestEnv, type TestEnv } from '../../scripts/db/common';

config({ path: resolve(process.cwd(), '.env.test.local'), quiet: true });

export function testDbStatus(): { ok: true; env: TestEnv } | { ok: false; reason: string } {
  if (!process.env.SQLSTUDIO_TEST_DATABASE) {
    return { ok: false, reason: 'no test SQL Server configured (.env.test.local missing or incomplete)' };
  }
  try {
    return { ok: true, env: loadTestEnv() };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'invalid test configuration' };
  }
}
