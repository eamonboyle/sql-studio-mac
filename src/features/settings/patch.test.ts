import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, SettingsPatchSchema, mergeSettings } from './contracts';

describe('SettingsPatchSchema', () => {
  it('keeps only the keys the caller sent (no defaults filled in)', () => {
    expect(SettingsPatchSchema.parse({ theme: 'light' })).toEqual({ theme: 'light' });
    expect(SettingsPatchSchema.parse({ formatting: { tabs: true } })).toEqual({ formatting: { tabs: true } });
  });

  it('does not reset other settings when merged', () => {
    const current = mergeSettings(DEFAULT_SETTINGS, { historyEnabled: true, editorFontSize: 16 });
    const next = mergeSettings(current, SettingsPatchSchema.parse({ theme: 'dark' }));
    expect(next).toMatchObject({ historyEnabled: true, editorFontSize: 16, theme: 'dark' });
  });

  it('still validates and rejects unknown keys', () => {
    expect(() => SettingsPatchSchema.parse({ editorFontSize: 3 })).toThrow();
    expect(() => SettingsPatchSchema.parse({ nope: 1 })).toThrow();
  });
});
