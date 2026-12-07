import { Connection, Request } from 'tedious';
import { config as loadEnv } from 'dotenv';
import { resolve } from 'node:path';
import { TEST_DB_PATTERN } from './guard';

export interface TestEnv {
  server: string;
  port: number;
  user: string;
  password: string;
  database: string;
  trustCert: boolean;
}

/** Loads .env.test.local and applies every safety guard. Throws on violation. */
export function loadTestEnv(): TestEnv {
  loadEnv({ path: resolve(process.cwd(), '.env.test.local') });
  const e = process.env;
  const server = e.SQLSTUDIO_TEST_SERVER ?? 'localhost';
  const database = e.SQLSTUDIO_TEST_DATABASE ?? '';
  if (!TEST_DB_PATTERN.test(database)) {
    throw new Error(`SQLSTUDIO_TEST_DATABASE must match ${TEST_DB_PATTERN} (got "${database}")`);
  }
  if (!['localhost', '127.0.0.1'].includes(server) && e.SQLSTUDIO_TEST_ALLOW_REMOTE !== '1') {
    throw new Error(`Refusing non-local server "${server}" without SQLSTUDIO_TEST_ALLOW_REMOTE=1`);
  }
  if (!e.SQLSTUDIO_TEST_USER || !e.SQLSTUDIO_TEST_PASSWORD) {
    throw new Error('SQLSTUDIO_TEST_USER / SQLSTUDIO_TEST_PASSWORD are required');
  }
  return {
    server,
    port: Number(e.SQLSTUDIO_TEST_PORT ?? 1433),
    user: e.SQLSTUDIO_TEST_USER,
    password: e.SQLSTUDIO_TEST_PASSWORD,
    database,
    trustCert: e.SQLSTUDIO_TEST_TRUST_CERT === '1',
  };
}

export function connect(env: TestEnv, database = 'master'): Promise<Connection> {
  return new Promise((res, rej) => {
    const conn = new Connection({
      server: env.server,
      authentication: { type: 'default', options: { userName: env.user, password: env.password } },
      options: {
        port: env.port,
        database,
        encrypt: true,
        trustServerCertificate: env.trustCert,
        rowCollectionOnRequestCompletion: false,
        requestTimeout: 300_000,
      },
    });
    conn.on('connect', (err) => (err ? rej(err) : res(conn)));
    conn.connect();
  });
}

export function exec(conn: Connection, sql: string): Promise<void> {
  return new Promise((res, rej) => {
    conn.execSqlBatch(new Request(sql, (err) => (err ? rej(err) : res())));
  });
}

export function scalarQuery(conn: Connection, sql: string): Promise<unknown> {
  return new Promise((res, rej) => {
    let v: unknown = null;
    const r = new Request(sql, (err) => (err ? rej(err) : res(v)));
    r.on('row', (cols: Array<{ value: unknown }>) => {
      v = cols[0]?.value ?? null;
    });
    conn.execSql(r);
  });
}

export function close(conn: Connection): Promise<void> {
  return new Promise((res) => {
    conn.on('end', () => res());
    conn.close();
  });
}

/** Splits T-SQL on lines consisting solely of GO (case-insensitive). */
export function splitBatches(sql: string): string[] {
  const batches: string[] = [];
  let cur: string[] = [];
  for (const line of sql.split(/\r?\n/)) {
    if (/^\s*GO\s*$/i.test(line)) {
      batches.push(cur.join('\n'));
      cur = [];
    } else cur.push(line);
  }
  batches.push(cur.join('\n'));
  return batches.filter((b) => b.trim().length > 0);
}
