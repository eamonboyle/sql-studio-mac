/**
 * Connections against the real test SQL Server. Read-only except one rolled-back CREATE TABLE in
 * sqlstudio_test (guarded by assertTestDatabase) that proves disconnect never commits.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import type { Connection } from 'tedious';
import { assertTestDatabase } from '../../scripts/db/guard';
import { close, connect, exec, scalarQuery } from '../../scripts/db/common';
import { CredentialStore } from '@features/connections/main/credentials';
import { ConnectionManager } from '@features/connections/main/manager';
import { ProfileStore } from '@features/connections/main/profiles';
import { ConnectionProfilesService } from '@features/connections/main/service';
import { createFakeCipher, createMemoryStorage, silentLogger } from '@features/connections/main/testing';
import type { ConnectionProfileDraft, ConnectionStatus } from '@features/connections/contracts';
import { describeDb, testServer } from './helpers';

const LIMITED_USER = 'sqlstudio_limited';
const limitedPassword = () => process.env.SQLSTUDIO_TEST_LIMITED_PASSWORD ?? 'SqlStudio_Limited_T3st!';

describeDb('connections (real SQL Server)', () => {
  const marker = `sqlstudio-it-${randomBytes(4).toString('hex')}`;
  let observer: Connection;
  let manager: ConnectionManager;
  let service: ConnectionProfilesService;
  let statuses: ConnectionStatus[];

  const env = () => testServer();
  const baseDraft = (overrides: Partial<ConnectionProfileDraft> = {}): ConnectionProfileDraft => ({
    name: 'Test server',
    server: env().server,
    port: env().port,
    authType: 'sql',
    username: env().user,
    environment: 'local',
    trustServerCertificate: env().trustCert,
    connectTimeoutMs: 5_000,
    ...overrides,
  });

  async function sessionCount(): Promise<number> {
    const n = await scalarQuery(
      observer,
      `SELECT COUNT(*) FROM sys.dm_exec_sessions WHERE program_name = N'SQL Studio' AND host_name = N'${marker}'`,
    );
    return Number(n);
  }

  async function waitForSessions(expected: number): Promise<number> {
    const deadline = Date.now() + 5_000;
    let n = await sessionCount();
    while (n !== expected && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
      n = await sessionCount();
    }
    return n;
  }

  beforeAll(async () => {
    observer = await connect(env(), env().database);
  });
  afterAll(async () => {
    await close(observer);
  });

  beforeEach(async () => {
    const storage = createMemoryStorage();
    const profiles = await ProfileStore.load(storage);
    const credentials = new CredentialStore(storage, createFakeCipher());
    statuses = [];
    manager = new ConnectionManager({
      profiles,
      credentials,
      log: silentLogger,
      workstationId: marker,
      onStatus: (s) => statuses.push(s),
    });
    service = new ConnectionProfilesService({ profiles, credentials, manager, log: silentLogger });
  });
  afterEach(async () => {
    await manager.disconnectAll();
  });

  it('connects with valid credentials and reads server properties', async () => {
    const p = await service.save(baseDraft());
    const status = await manager.connect(p.id, { password: env().password });
    expect(status).toMatchObject({ profileId: p.id, state: 'connected' });
    expect(status.serverInfo?.productVersion).toMatch(/^\d+\.\d+\./);
    expect(status.serverInfo?.versionLine).toMatch(/Microsoft SQL Server/);
    expect(status.serverVersion).toMatch(/^SQL Server \d{4}|Azure/);
    expect(statuses.map((s) => s.state)).toEqual(['connecting', 'connected']);
    expect(manager.listStatuses()).toEqual([status]);
    expect(await waitForSessions(1)).toBe(1);
  });

  it('rejects an invalid password with auth_failed (18456)', async () => {
    const p = await service.save(baseDraft());
    await expect(manager.connect(p.id, { password: 'definitely-wrong' })).rejects.toMatchObject({
      code: 'auth_failed',
      kind: 'connection',
      details: { number: 18456 },
    });
    expect(manager.getStatus(p.id)).toMatchObject({ state: 'error', error: { code: 'auth_failed', number: 18456 } });
    expect(manager.getStatus(p.id).error?.message).not.toContain('definitely-wrong');
  });

  it('requires a password when none is saved or in memory', async () => {
    const p = await service.save(baseDraft());
    await expect(manager.connect(p.id)).rejects.toMatchObject({ code: 'password_required' });
  });

  it('connects later from the saved (encrypted) password', async () => {
    const p = await service.save(baseDraft({ rememberPassword: true }), env().password);
    expect(p.hasSavedPassword).toBe(true);
    await expect(manager.connect(p.id)).resolves.toMatchObject({ state: 'connected' });
  });

  it('reports unreachable servers with host:port', async () => {
    const refused = await service.test(baseDraft({ server: '127.0.0.1', port: 1, connectTimeoutMs: 2_000 }), 'x');
    expect(refused).toMatchObject({ ok: false, error: { code: 'unreachable', kind: 'connection' } });
    expect(refused.error?.message).toContain('127.0.0.1:1');

    const started = Date.now();
    const blackhole = await service.test(baseDraft({ server: '10.255.255.1', connectTimeoutMs: 1_000 }), 'x');
    expect(blackhole).toMatchObject({ ok: false, error: { code: 'unreachable' } });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('rejects an untrusted (self-signed) certificate unless trust is opted in', async () => {
    const result = await service.test(baseDraft({ encrypt: true, trustServerCertificate: false }), env().password);
    expect(result).toMatchObject({ ok: false, error: { code: 'certificate', kind: 'connection' } });
    expect(result.error?.message).toMatch(/certificate/i);
    expect(result.error?.message).toContain('Trust server certificate');
  });

  it('maps an unknown default database to database_unavailable (4060)', async () => {
    const result = await service.test(baseDraft({ defaultDatabase: 'sqlstudio_test_does_not_exist' }), env().password);
    expect(result).toMatchObject({ ok: false, error: { code: 'database_unavailable', number: 4060 } });
  });

  it('test() succeeds without persisting anything and closes its connection', async () => {
    const result = await service.test(baseDraft(), env().password);
    expect(result).toMatchObject({ ok: true });
    expect(result.serverVersion).toBeTruthy();
    expect(result.durationMs).toBeGreaterThan(0);
    expect(await service.list()).toEqual([]);
    expect(manager.listStatuses()).toEqual([]);
    expect(await waitForSessions(0)).toBe(0);
  });

  it('keeps two profiles connected at the same time (sa + limited login)', async () => {
    const admin = await service.save(baseDraft({ name: 'Admin' }));
    const limited = await service.save(
      baseDraft({ name: 'Limited', username: LIMITED_USER, environment: 'production' }),
    );
    const [a, b] = await Promise.all([
      manager.connect(admin.id, { password: env().password }),
      manager.connect(limited.id, { password: limitedPassword() }),
    ]);
    expect([a.state, b.state]).toEqual(['connected', 'connected']);
    const [whoA] = await manager.runMetadataQuery<{ who: string }>(admin.id, 'SELECT SUSER_SNAME() AS who');
    const [whoB] = await manager.runMetadataQuery<{ who: string }>(limited.id, 'SELECT SUSER_SNAME() AS who');
    expect(whoA?.who).toBe(env().user);
    expect(whoB?.who).toBe(LIMITED_USER);
    expect(await waitForSessions(2)).toBe(2);
  });

  it('disconnect closes every connection for the profile and rolls back open transactions', async () => {
    const p = await service.save(baseDraft());
    await manager.connect(p.id, { password: env().password });
    const probe = `it_txn_probe_${randomBytes(4).toString('hex')}`;

    const tab1 = await manager.openConnection(p.id, { purpose: 'query', database: env().database });
    const tab2 = await manager.openConnection(p.id, { purpose: 'query', database: env().database });
    await assertTestDatabase(tab1);
    await exec(tab1, `BEGIN TRANSACTION; CREATE TABLE dbo.${probe} (id int);`);
    expect(await scalarQuery(tab1, `SELECT OBJECT_ID(N'dbo.${probe}')`)).not.toBeNull();

    let disposed = 0;
    manager.onDisconnect(p.id, async () => {
      disposed += 1;
    });
    await manager.runMetadataQuery(p.id, 'SELECT 1 AS one');
    expect(await waitForSessions(3)).toBe(3);

    const status = await manager.disconnect(p.id);
    expect(status).toEqual({ profileId: p.id, state: 'disconnected' });
    expect(disposed).toBe(1);
    expect(tab1.closed && tab2.closed).toBe(true);
    expect(await waitForSessions(0)).toBe(0);
    expect(await scalarQuery(observer, `SELECT OBJECT_ID(N'dbo.${probe}')`)).toBeNull();
    await expect(manager.runMetadataQuery(p.id, 'SELECT 1')).rejects.toMatchObject({ code: 'not_connected' });
    await expect(manager.openConnection(p.id, { purpose: 'query' })).rejects.toMatchObject({ code: 'not_connected' });
  });

  it('serialises concurrent metadata queries on one connection', async () => {
    const p = await service.save(baseDraft());
    await manager.connect(p.id, { password: env().password });
    const sql = `WAITFOR DELAY '00:00:00.250';
      SELECT @@SPID AS spid, @n AS n, CONVERT(varchar(30), SYSDATETIME(), 126) AS finishedAt`;
    const started = Date.now();
    const results = await Promise.all(
      [1, 2, 3].map((n) => manager.runMetadataQuery<{ spid: number; n: number; finishedAt: string }>(p.id, sql, { n })),
    );
    const rows = results.map((r) => r[0]);
    expect(new Set(rows.map((r) => r?.spid)).size).toBe(1);
    expect(rows.map((r) => r?.n)).toEqual([1, 2, 3]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(700);
    const finished = rows.map((r) => r?.finishedAt ?? '');
    expect([...finished].sort()).toEqual(finished);
  });

  it('runs metadata in a requested database, times out cleanly and keeps working', async () => {
    const p = await service.save(baseDraft());
    await manager.connect(p.id, { password: env().password });
    const [db] = await manager.runMetadataQuery<{ db: string }>(p.id, 'SELECT DB_NAME() AS db', undefined, {
      database: env().database,
    });
    expect(db?.db).toBe(env().database);
    await expect(
      manager.runMetadataQuery(p.id, "WAITFOR DELAY '00:00:03'; SELECT 1 AS x", undefined, { timeoutMs: 300 }),
    ).rejects.toMatchObject({ code: 'timeout' });
    const [after] = await manager.runMetadataQuery<{ x: number }>(p.id, 'SELECT 42 AS x');
    expect(after?.x).toBe(42);
  });

  it('surfaces the limited login’s metadata permissions', async () => {
    const p = await service.save(baseDraft({ username: LIMITED_USER }));
    await manager.connect(p.id, { password: limitedPassword() });
    const opts = { database: env().database };
    const tables = await manager.runMetadataQuery<{ name: string }>(
      p.id,
      "SELECT SCHEMA_NAME(schema_id) + N'.' + name AS name FROM sys.tables ORDER BY 1",
      undefined,
      opts,
    );
    const names = tables.map((t) => t.name);
    expect(names).toContain('sales.Customers');
    expect(names).not.toContain('dbo.BigTable');
    const [def] = await manager.runMetadataQuery<{ def: string | null }>(
      p.id,
      'SELECT OBJECT_DEFINITION(OBJECT_ID(@name)) AS def',
      { name: 'dbo.usp_WithParams' },
      opts,
    );
    expect(def?.def).toBeNull();
    await expect(
      manager.runMetadataQuery(p.id, 'SELECT TOP (1) * FROM hr.Employees', undefined, opts),
    ).rejects.toMatchObject({ code: 'permission_denied', kind: 'sql', details: { number: 229 } });
    // The metadata connection survives the error.
    const [ok] = await manager.runMetadataQuery<{ n: number }>(
      p.id,
      'SELECT COUNT(*) AS n FROM sales.Customers',
      undefined,
      opts,
    );
    expect(ok?.n).toBe(5);
  });
});
