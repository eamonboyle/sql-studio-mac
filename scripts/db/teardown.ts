import { assertTestDatabase } from './guard';
import { close, connect, exec, loadTestEnv, scalarQuery } from './common';

async function main(): Promise<void> {
  const env = loadTestEnv();
  const dbIdent = `[${env.database}]`;
  const exists = await (async () => {
    const m = await connect(env, 'master');
    try {
      return (await scalarQuery(m, `SELECT DB_ID(N'${env.database}')`)) !== null;
    } finally {
      await close(m);
    }
  })();
  if (!exists) {
    console.log(`[teardown] ${env.database} does not exist; nothing to do`);
    return;
  }
  const t = await connect(env, env.database);
  try {
    await assertTestDatabase(t); // pattern + extended-property marker
  } finally {
    await close(t);
  }
  const m = await connect(env, 'master');
  try {
    await exec(m, `ALTER DATABASE ${dbIdent} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ${dbIdent};`);
    console.log(`[teardown] dropped ${env.database}`);
  } finally {
    await close(m);
  }
}

main().catch((err) => {
  console.error(`[teardown] FAILED: ${(err as Error).message}`);
  process.exit(1);
});
