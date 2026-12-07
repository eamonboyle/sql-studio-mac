import { describe, expect, it } from 'vitest';
import { envColor } from './environment';

describe('envColor', () => {
  it('maps kinds to CSS variables and validates custom hex colors', () => {
    expect(envColor('production')).toBe('var(--env-production)');
    expect(envColor('custom', '#AABBCC')).toBe('#AABBCC');
    expect(envColor('custom', 'red; background:url(x)')).toBe('var(--env-local)');
    expect(envColor('custom')).toBe('var(--env-local)');
  });
});
