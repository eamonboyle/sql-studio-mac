/** Prints (once, visibly) why SQL Server integration tests are skipped. */
import { testDbStatus } from './setup';

export default function globalSetup(): void {
  const status = testDbStatus();
  if (status.ok) {
    process.stdout.write(`\n[integration] using test database ${status.env.database} on ${status.env.server}\n`);
  } else {
    process.stdout.write(`\n[integration] SQL Server tests SKIPPED: ${status.reason}.\n`);
  }
}
