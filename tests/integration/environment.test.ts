import { expect, it } from 'vitest';
import { Connection, Request } from 'tedious';
import { describeDb, testServer } from './helpers';

/** Proves the integration harness reaches the designated test database. Read-only. */
describeDb('test SQL Server', () => {
  it('connects to a sqlstudio_test* database', async () => {
    const env = testServer();
    const conn = new Connection({
      server: env.server,
      authentication: { type: 'default', options: { userName: env.user, password: env.password } },
      options: { port: env.port, database: env.database, encrypt: true, trustServerCertificate: env.trustCert },
    });
    await new Promise<void>((res, rej) => {
      conn.on('connect', (err) => (err ? rej(err) : res()));
      conn.connect();
    });
    try {
      const db = await new Promise<unknown>((res, rej) => {
        let value: unknown;
        const req = new Request('SELECT DB_NAME()', (err) => (err ? rej(err) : res(value)));
        req.on('row', (cols: Array<{ value: unknown }>) => {
          value = cols[0]?.value;
        });
        conn.execSql(req);
      });
      expect(db).toMatch(/^sqlstudio_test/);
    } finally {
      conn.close();
    }
  });
});
