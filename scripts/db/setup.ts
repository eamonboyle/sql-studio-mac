import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertTestDatabase } from './guard';
import { close, connect, exec, loadTestEnv, scalarQuery, splitBatches } from './common';

async function main(): Promise<void> {
  const env = loadTestEnv();
  const dbIdent = `[${env.database}]`; // validated against the strict pattern above
  console.log(`[setup] ${env.server}:${env.port} database ${env.database}`);

  const master = await connect(env, 'master');
  let created = false;
  try {
    created = Number(await scalarQuery(master, `SELECT CASE WHEN DB_ID(N'${env.database}') IS NULL THEN 1 ELSE 0 END`)) === 1;
    if (created) await exec(master, `CREATE DATABASE ${dbIdent}`);
  } finally {
    await close(master);
  }

  const conn = await connect(env, env.database);
  try {
    // Guard BEFORE the fixture's cleanup drops every object: an existing database must already be a marked
    // fixture database. One we just created is empty, so it is marked here.
    if (created) {
      await exec(conn, "EXEC sys.sp_addextendedproperty @name = N'sqlstudio_fixture', @value = N'true'");
    }
    await assertTestDatabase(conn);
    const batches = splitBatches(readFileSync(resolve(process.cwd(), 'tests/fixtures/sqlstudio_test.sql'), 'utf8'));
    console.log(`[setup] executing ${batches.length} batches`);
    // tedious defaults leave QUOTED_IDENTIFIER ON; the fixture's own SET batch keeps it that way.
    for (const [i, batch] of batches.entries()) {
      try {
        await exec(conn, batch);
      } catch (err) {
        throw new Error(`batch ${i + 1}/${batches.length} failed: ${(err as Error).message}\n${batch.slice(0, 300)}`);
      }
    }
    const limitedPw = process.env.SQLSTUDIO_TEST_LIMITED_PASSWORD;
    if (limitedPw) {
      await exec(conn, `ALTER LOGIN sqlstudio_limited WITH PASSWORD = N'${limitedPw.replace(/'/g, "''")}'`);
    }
    // Optional screenshot login: owns the test database and can't see any other user database
    // (DENY VIEW ANY DATABASE), so screenshots never show real databases on a shared server.
    const screensPw = process.env.SQLSTUDIO_SCREENS_PASSWORD;
    if (screensPw) {
      const pw = screensPw.replace(/'/g, "''");
      const db = await assertTestDatabase(conn);
      await exec(
        conn,
        `IF SUSER_ID(N'sqlstudio_screens') IS NULL
           CREATE LOGIN sqlstudio_screens WITH PASSWORD = N'${pw}', CHECK_POLICY = OFF, DEFAULT_DATABASE = ${dbIdent};
         ELSE ALTER LOGIN sqlstudio_screens WITH PASSWORD = N'${pw}', DEFAULT_DATABASE = ${dbIdent};
         EXEC (N'USE master; DENY VIEW ANY DATABASE TO sqlstudio_screens;');`,
      );
      await exec(conn, `ALTER AUTHORIZATION ON DATABASE::${dbIdent} TO sqlstudio_screens`);
      console.log(`[setup] screenshot login sqlstudio_screens owns ${db}`);
    }
    const db = await assertTestDatabase(conn);
    const rows = await scalarQuery(conn, 'SELECT COUNT(*) FROM dbo.BigTable');
    console.log(`[setup] OK: ${db} ready (dbo.BigTable rows: ${rows})`);
  } finally {
    await close(conn);
  }
}

main().catch((err) => {
  console.error(`[setup] FAILED: ${(err as Error).message}`);
  process.exit(1);
});
