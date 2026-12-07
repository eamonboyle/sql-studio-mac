import { describe, expect, it } from 'vitest';
import { OMITTED, REDACTED, createLogger, type LogRecord } from './logger';

function capture() {
  const records: LogRecord[] = [];
  return { records, log: createLogger((r) => records.push(r), { minLevel: 'debug' }) };
}

describe('sanitised logger', () => {
  it('redacts secret-looking keys at any depth', () => {
    const { records, log } = capture();
    log.info('connection.test', {
      profileId: 'p1',
      password: 'hunter2',
      Pwd: 'x',
      clientSecret: 's',
      accessToken: 't',
      nested: { credentials: { user: 'sa' }, savedPassword: 'p' },
    });
    const text = JSON.stringify(records);
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('"sa"');
    expect(records[0]?.meta).toEqual({
      profileId: 'p1',
      password: REDACTED,
      Pwd: REDACTED,
      clientSecret: REDACTED,
      accessToken: REDACTED,
      nested: { credentials: REDACTED, savedPassword: REDACTED },
    });
  });

  it('never logs SQL text or row data', () => {
    const { records, log } = capture();
    log.info('query.done', { sql: 'SELECT secret FROM t', rows: [[1, 'alice']], values: ['bob'], rowCount: 2 });
    expect(records[0]?.meta).toEqual({ sql: OMITTED, rows: OMITTED, values: OMITTED, rowCount: 2 });
  });

  it('reduces errors to name/code/number (messages can echo user data)', () => {
    const { records, log } = capture();
    const err = Object.assign(new Error("Login failed for user 'sa' with password 'hunter2'"), {
      code: 'ELOGIN',
      number: 18456,
    });
    log.error('connect.failed', { error: err });
    expect(records[0]?.meta).toEqual({ error: { name: 'Error', code: 'ELOGIN', number: 18456 } });
    expect(JSON.stringify(records)).not.toContain('hunter2');
  });

  it('truncates long strings and rejects free-form event names', () => {
    const { records, log } = capture();
    log.warn('SELECT * FROM users', { note: 'x'.repeat(500) });
    expect(records[0]?.event).toBe('invalid_event_name');
    expect(String(records[0]?.meta?.note).length).toBeLessThan(220);
  });

  it('respects the minimum level and never throws from a failing sink', () => {
    const records: LogRecord[] = [];
    const log = createLogger((r) => records.push(r), { minLevel: 'warn' });
    log.info('ignored');
    log.warn('kept');
    expect(records.map((r) => r.event)).toEqual(['kept']);
    const broken = createLogger(() => {
      throw new Error('disk full');
    });
    expect(() => broken.error('x')).not.toThrow();
  });
});
