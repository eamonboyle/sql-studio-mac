import { describe, expect, it } from 'vitest';
import { ConnectionError, RequestError } from 'tedious';
import { mapConnectError, mapRequestError } from './errors';

const ctx = { server: 'db.local', port: 1433, username: 'app', connectTimeoutMs: 15_000 };

function withCause(err: Error, cause: Error & { code?: string }): Error {
  Object.defineProperty(err, 'cause', { value: cause });
  return err;
}

describe('connection error mapping', () => {
  it('maps login failure 18456 to auth_failed and keeps the server number/state', () => {
    const err = new ConnectionError("Login failed for user 'app'.", 'ELOGIN');
    const mapped = mapConnectError(err, {
      ...ctx,
      serverMessages: [{ number: 18456, state: 1, class: 14, message: "Login failed for user 'app'." }],
    });
    expect(mapped).toMatchObject({ code: 'auth_failed', kind: 'connection', number: 18456, state: 1, severity: 14 });
    expect(mapped.message).toMatch(/^Login failed for app\. Check the username and password/);
  });

  it('prefers "cannot open database" (4060) over the generic login failure', () => {
    const mapped = mapConnectError(new ConnectionError('Login failed.', 'ELOGIN'), {
      ...ctx,
      serverMessages: [
        { number: 4060, state: 1, class: 11, message: 'Cannot open database "nope" requested by the login.' },
        { number: 18456, state: 1, class: 14, message: 'Login failed.' },
      ],
    });
    expect(mapped).toMatchObject({ code: 'database_unavailable', number: 4060 });
    expect(mapped.message).toContain('Cannot open database "nope"');
  });

  it('maps self-signed / untrusted certificates with trust guidance', () => {
    const cause = Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
    const err = withCause(
      new ConnectionError('Failed to connect to db.local:1433 - self-signed certificate', 'ESOCKET'),
      cause,
    );
    const mapped = mapConnectError(err, ctx);
    expect(mapped.code).toBe('certificate');
    expect(mapped.message).toContain('self-signed certificate');
    expect(mapped.message).toContain('Trust server certificate');
    const altName = withCause(
      new ConnectionError('x', 'ESOCKET'),
      Object.assign(new Error('Hostname/IP does not match'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }),
    );
    expect(mapConnectError(altName, ctx).code).toBe('certificate');
  });

  it('maps timeouts, refused connections and DNS failures to unreachable with host:port', () => {
    const timeout = mapConnectError(new ConnectionError('Failed to connect in 15000ms', 'ETIMEOUT'), ctx);
    expect(timeout).toMatchObject({ code: 'unreachable', kind: 'connection' });
    expect(timeout.message).toContain('db.local:1433 within 15s');

    const refused = withCause(
      new ConnectionError('Failed to connect to db.local:1 - Could not connect (sequence)', 'ESOCKET'),
      Object.assign(
        new AggregateError(
          [Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })],
          'Could not connect (sequence)',
        ),
      ),
    );
    const refusedMapped = mapConnectError(refused, { ...ctx, port: 1 });
    expect(refusedMapped.code).toBe('unreachable');
    expect(refusedMapped.message).toContain('db.local:1');

    const dns = withCause(
      new ConnectionError('getaddrinfo ENOTFOUND', 'ESOCKET'),
      Object.assign(new Error('getaddrinfo ENOTFOUND nope'), { code: 'ENOTFOUND' }),
    );
    expect(mapConnectError(dns, { ...ctx, server: 'nope' }).message).toContain('resolve host “nope”');
  });

  it('maps named-instance lookup failures to instance_lookup with TCP port guidance', () => {
    const named = { server: 'db.local', instanceName: 'SQLEXPRESS', connectTimeoutMs: 2000 };
    for (const err of [
      new ConnectionError('Failed to connect to db.local\\SQLEXPRESS in 2000ms', 'ETIMEOUT'),
      new ConnectionError('Port for SQLEXPRESS not found', 'EINSTLOOKUP'),
    ]) {
      const mapped = mapConnectError(err, named);
      expect(mapped.code).toBe('instance_lookup');
      expect(mapped.message).toMatch(/UDP 1434/);
      expect(mapped.message).toMatch(/TCP port/);
    }
  });
});

describe('request error mapping', () => {
  function requestError(message: string, number: number, code = 'EREQUEST'): RequestError {
    return Object.assign(new RequestError(message, code), { number, state: 1, class: 14, lineNumber: 1 });
  }

  it('classifies permission errors and keeps SQL Server details', () => {
    expect(mapRequestError(requestError('The SELECT permission was denied', 229))).toMatchObject({
      code: 'permission_denied',
      kind: 'sql',
      number: 229,
      state: 1,
      severity: 14,
      line: 1,
    });
    expect(mapRequestError(requestError('Invalid object name', 208))).toMatchObject({ code: 'sql_error', number: 208 });
  });

  it('maps timeouts and lost connections', () => {
    expect(mapRequestError(new RequestError('Timeout: Request failed to complete in 500ms', 'ETIMEOUT')).code).toBe(
      'timeout',
    );
    expect(mapRequestError(new RequestError('Connection closed before request completed.', 'ECLOSE')).code).toBe(
      'connection_lost',
    );
  });
});
