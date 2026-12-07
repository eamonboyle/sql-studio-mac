import { describe, expect, it } from 'vitest';
import { ConnectionProfileSchema, type ConnectionProfile } from '../contracts';
import { buildTediousConfig, resolveEndpoint } from './tedious-config';

function profile(overrides: Partial<ConnectionProfile> = {}): ConnectionProfile {
  return ConnectionProfileSchema.parse({
    id: 'p1',
    name: 'Dev',
    server: 'db.local',
    authType: 'sql',
    username: 'app',
    environment: 'development',
    ...overrides,
  });
}

describe('tedious config mapping', () => {
  it('maps SQL authentication with secure, timezone-stable options', () => {
    const config = buildTediousConfig(profile({ port: 14330, queryTimeoutMs: 0 }), 's3cret', { purpose: 'query' });
    expect(config.server).toBe('db.local');
    expect(config.authentication).toEqual({ type: 'default', options: { userName: 'app', password: 's3cret' } });
    expect(config.options).toMatchObject({
      port: 14330,
      encrypt: true,
      trustServerCertificate: false,
      connectTimeout: 15_000,
      requestTimeout: 0,
      appName: 'SQL Studio',
      useUTC: true,
      useColumnNames: false,
      rowCollectionOnRequestCompletion: false,
      rowCollectionOnDone: false,
    });
    expect(config.options).not.toHaveProperty('instanceName');
    expect(config.options).not.toHaveProperty('database');
  });

  it('maps NTLM credentials with the domain', () => {
    const config = buildTediousConfig(profile({ authType: 'ntlm', domain: 'CORP' }), 'pw', { purpose: 'metadata' });
    expect(config.authentication).toEqual({
      type: 'ntlm',
      options: { userName: 'app', password: 'pw', domain: 'CORP' },
    });
  });

  it('uses the instance name only when the port is empty', () => {
    expect(resolveEndpoint({ instanceName: 'SQLEXPRESS' })).toEqual({ instanceName: 'SQLEXPRESS' });
    expect(resolveEndpoint({ port: 1500, instanceName: 'SQLEXPRESS' })).toEqual({ port: 1500 });
    expect(resolveEndpoint({})).toEqual({ port: 1433 });
    const config = buildTediousConfig(profile({ instanceName: 'SQLEXPRESS' }), 'pw', { purpose: 'query' });
    expect(config.options?.instanceName).toBe('SQLEXPRESS');
    expect(config.options?.port).toBeUndefined();
  });

  it('uses the user query timeout only for query connections', () => {
    const p = profile({ queryTimeoutMs: 120_000, trustServerCertificate: true, defaultDatabase: 'app_db' });
    expect(buildTediousConfig(p, 'pw', { purpose: 'query' }).options?.requestTimeout).toBe(120_000);
    expect(buildTediousConfig(p, 'pw', { purpose: 'metadata' }).options?.requestTimeout).toBe(30_000);
    const scoped = buildTediousConfig(p, 'pw', { purpose: 'query', database: 'other', appName: 'SQL Studio - Query' });
    expect(scoped.options).toMatchObject({
      database: 'other',
      appName: 'SQL Studio - Query',
      trustServerCertificate: true,
    });
    expect(buildTediousConfig(p, 'pw', { purpose: 'test' }).options?.database).toBe('app_db');
  });

  it('asks the patched driver for exact values only on query connections', () => {
    expect(buildTediousConfig(profile(), 'pw', { purpose: 'query' }).options?.exactValues).toBe(true);
    expect(buildTediousConfig(profile(), 'pw', { purpose: 'metadata' }).options?.exactValues).toBe(false);
    expect(buildTediousConfig(profile(), 'pw', { purpose: 'test' }).options?.exactValues).toBe(false);
  });
});
