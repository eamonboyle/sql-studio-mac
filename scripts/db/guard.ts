import type { Connection } from 'tedious';
import { Request } from 'tedious';

export const TEST_DB_PATTERN = /^sqlstudio_test(_[a-z0-9_]+)?$/;

/** Runs a query and returns the first column of the first row (or null). */
function scalar(conn: Connection, sql: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let value: unknown = null;
    const req = new Request(sql, (err) => (err ? reject(err) : resolve(value)));
    req.on('row', (cols: Array<{ value: unknown }>) => {
      value = cols[0]?.value ?? null;
    });
    conn.execSql(req);
  });
}

/**
 * Throws unless the connection is currently in a sqlstudio_test* database that carries the
 * `sqlstudio_fixture = 'true'` database extended property. Call before any destructive operation.
 */
export async function assertTestDatabase(conn: Connection): Promise<string> {
  const db = String(await scalar(conn, 'SELECT DB_NAME()'));
  if (!TEST_DB_PATTERN.test(db)) {
    throw new Error(`Refusing: "${db}" is not a sqlstudio_test database`);
  }
  const prop = await scalar(
    conn,
    "SELECT CONVERT(nvarchar(50), value) FROM sys.extended_properties WHERE class = 0 AND name = N'sqlstudio_fixture'",
  );
  if (prop !== 'true') {
    throw new Error(`Refusing: database "${db}" lacks extended property sqlstudio_fixture='true' (run scripts/db/setup.ts)`);
  }
  return db;
}
