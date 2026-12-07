import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  SETTINGS_VERSION,
  SettingsPatchSchema,
  mergeSettings,
  migrateSettings,
  stepZoom,
} from './contracts';

describe('settings', () => {
  it('has safe defaults (history and unsaved-text restore are opt-in)', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({
      theme: 'system',
      editorFontSize: 13,
      selectTopCount: 1000,
      previewRowLimit: 10_000,
      confirmProductionExecution: true,
      historyEnabled: false,
      restoreUnsavedText: false,
      formatting: { keywordCase: 'upper', indent: 4, tabs: false },
    });
  });

  it('merges partial patches, including nested formatting', () => {
    const patch = SettingsPatchSchema.parse({ theme: 'light', formatting: { indent: 2 } });
    const next = mergeSettings(DEFAULT_SETTINGS, patch);
    expect(next.theme).toBe('light');
    expect(next.formatting).toEqual({ keywordCase: 'upper', indent: 2, tabs: false });
    expect(next.editorFontSize).toBe(13);
  });

  it('rejects unknown keys and out-of-range values in patches', () => {
    expect(SettingsPatchSchema.safeParse({ nope: 1 }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ editorFontSize: 200 }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ version: 2 }).success).toBe(false);
  });

  it('normalises stored data, keeping valid fields and dropping invalid ones', () => {
    const s = migrateSettings({ theme: 'dark', editorFontSize: 'huge', historyEnabled: true, extra: 1 });
    expect(s.theme).toBe('dark');
    expect(s.editorFontSize).toBe(13);
    expect(s.historyEnabled).toBe(true);
    expect(s).not.toHaveProperty('extra');
    expect(migrateSettings(null)).toEqual(DEFAULT_SETTINGS);
  });

  it('clamps out-of-range numbers from older files instead of discarding them', () => {
    const s = migrateSettings({
      version: 1,
      editorFontSize: 9,
      appZoom: 0.75,
      previewRowLimit: 10_000_000,
      selectTopCount: 0,
      historyLimit: 5,
      queryTimeoutMs: -5,
      connectTimeoutMs: 999_999,
    });
    expect(s).toMatchObject({
      version: SETTINGS_VERSION,
      editorFontSize: 10,
      appZoom: 0.8,
      previewRowLimit: 1_000_000,
      selectTopCount: 1,
      historyLimit: 10,
      queryTimeoutMs: 0,
      connectTimeoutMs: 300_000,
    });
  });

  it('rounds fractional values, ignores non-finite ones and keeps valid nested formatting fields', () => {
    const s = migrateSettings({
      editorFontSize: 13.6,
      previewRowLimit: Number.NaN,
      appZoom: 1.12,
      formatting: { indent: 2, keywordCase: 'shout', tabs: true, extra: 1 },
    });
    expect(s.editorFontSize).toBe(14);
    expect(s.previewRowLimit).toBe(DEFAULT_SETTINGS.previewRowLimit);
    expect(s.appZoom).toBe(1.1);
    expect(s.formatting).toEqual({ keywordCase: 'upper', indent: 2, tabs: true });
  });

  it('migrates garbage and non-objects to defaults', () => {
    for (const raw of [undefined, 3, 'x', [], [1]]) expect(migrateSettings(raw)).toEqual(DEFAULT_SETTINGS);
  });

  it('is idempotent', () => {
    const once = migrateSettings({ theme: 'light', previewRowLimit: 5_000_000, formatting: { tabs: true } });
    expect(migrateSettings(once)).toEqual(once);
  });

  it('steps app zoom through the fixed ladder', () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(1.5, 1)).toBe(1.5);
    expect(stepZoom(0.8, -1)).toBe(0.8);
    expect(stepZoom(1.25, 0)).toBe(1);
    expect(stepZoom(1.05, 1)).toBe(1.1);
  });

  it('caps the preview row limit at 1,000,000 in patches', () => {
    expect(SettingsPatchSchema.safeParse({ previewRowLimit: 1_000_001 }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ previewRowLimit: 1_000_000 }).success).toBe(true);
  });
});
