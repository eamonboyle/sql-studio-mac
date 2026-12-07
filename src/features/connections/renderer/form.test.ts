import { describe, expect, it } from 'vitest';
import { emptyForm, formToDraft } from './form';

const valid = { ...emptyForm(), name: 'Local', server: 'localhost', username: 'sa' };

describe('connection form', () => {
  it('converts seconds to milliseconds and an empty port to "use instance name"', () => {
    const r = formToDraft({
      ...valid,
      port: '',
      instanceName: 'SQLEXPRESS',
      connectTimeoutSec: '5',
      queryTimeoutSec: '0',
    });
    expect(r).toMatchObject({
      ok: true,
      draft: { port: undefined, instanceName: 'SQLEXPRESS', connectTimeoutMs: 5000, queryTimeoutMs: 0 },
    });
  });

  it('reports per-field messages, mapping timeout paths back to their fields', () => {
    const r = formToDraft({ ...valid, name: '', port: 'abc', connectTimeoutSec: '0.5', authType: 'ntlm' });
    expect(r).toEqual({
      ok: false,
      errors: {
        name: 'Enter a name.',
        port: 'Port must be a whole number.',
        connectTimeoutSec: 'Connect timeout must be at least 1 second.',
        domain: 'Enter the Windows domain.',
      },
    });
  });

  it('only sends a custom color for the custom environment', () => {
    const custom = formToDraft({ ...valid, environment: 'custom', environmentColor: '#112233' });
    const prod = formToDraft({ ...valid, environment: 'production', environmentColor: '#112233' });
    expect(custom.ok && custom.draft.environmentColor).toBe('#112233');
    expect(prod.ok && prod.draft.environmentColor).toBeUndefined();
  });
});
