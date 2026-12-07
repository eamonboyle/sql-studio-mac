import { describe, expect, it } from 'vitest';
import { ConnectionProfileDraftSchema, productNameFor, profileAddress } from './contracts';

const base = { name: 'Local', server: 'localhost', authType: 'sql', username: 'sa', environment: 'local' } as const;

describe('connection profile validation', () => {
  it('applies secure defaults and leaves the port optional', () => {
    const p = ConnectionProfileDraftSchema.parse(base);
    expect(p).toMatchObject({
      encrypt: true,
      trustServerCertificate: false,
      connectTimeoutMs: 15_000,
      queryTimeoutMs: 0,
      rememberPassword: false,
      historyEnabled: true,
    });
    expect(p.port).toBeUndefined();
  });

  it('turns blank optional fields into undefined and trims text', () => {
    const p = ConnectionProfileDraftSchema.parse({
      ...base,
      name: '  Dev  ',
      instanceName: '  ',
      defaultDatabase: '',
      domain: ' ',
    });
    expect(p.name).toBe('Dev');
    expect(p.instanceName).toBeUndefined();
    expect(p.defaultDatabase).toBeUndefined();
    expect(p.domain).toBeUndefined();
  });

  it('requires a domain for NTLM', () => {
    const r = ConnectionProfileDraftSchema.safeParse({ ...base, authType: 'ntlm' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]).toMatchObject({ path: ['domain'], message: 'Enter the Windows domain.' });
    expect(ConnectionProfileDraftSchema.safeParse({ ...base, authType: 'ntlm', domain: 'CORP' }).success).toBe(true);
  });

  it('rejects host strings with an instance or port embedded, with friendly messages', () => {
    const r = ConnectionProfileDraftSchema.safeParse({ ...base, server: 'host\\SQLEXPRESS' });
    expect(r.error?.issues[0]?.message).toMatch(/named instance under Advanced/);
    const withPort = ConnectionProfileDraftSchema.safeParse({ ...base, server: 'host,1433' });
    expect(withPort.error?.issues[0]?.message).toMatch(/port in the Port field/);
    const empty = ConnectionProfileDraftSchema.safeParse({ ...base, name: ' ', port: 70000 });
    expect(empty.error?.issues.map((i) => i.message)).toEqual(['Enter a name.', 'Port must be 1–65535.']);
  });
});

describe('display helpers', () => {
  it('formats the address shown in the explorer', () => {
    expect(profileAddress({ server: 'db', port: 1433 })).toBe('db');
    expect(profileAddress({ server: 'db', port: 14330 })).toBe('db:14330');
    expect(profileAddress({ server: 'db', instanceName: 'SQLEXPRESS' })).toBe('db\\SQLEXPRESS');
    expect(profileAddress({ server: 'db' })).toBe('db');
  });

  it('names the product from the major version and engine edition', () => {
    expect(productNameFor('17.0.1000.7', 3)).toBe('SQL Server 2025');
    expect(productNameFor('16.0.4135.4', 2)).toBe('SQL Server 2022');
    expect(productNameFor('12.0.2000.8', 5)).toBe('Azure SQL Database');
    expect(productNameFor('99.0.1', 3)).toBe('SQL Server 99.x');
  });
});
