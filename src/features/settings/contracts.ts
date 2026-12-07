/**
 * Settings contracts + defaults. Isomorphic: zod + types only.
 * Persisted by settings/main as settings.json (versioned envelope, atomic writes).
 */
import { z } from 'zod';
import { defineEvent, defineInvoke, output, payload } from '@shared/ipc/contract';

/** v2: font size 10-24, zoom 0.8-1.5, preview rows capped at 1,000,000 (existing values are clamped on load). */
export const SETTINGS_VERSION = 2;

/** Inclusive limits for numeric settings. The persisted file is clamped to these on load. */
export const SETTING_LIMITS = {
  editorFontSize: { min: 10, max: 24 },
  appZoom: { min: 0.8, max: 1.5 },
  connectTimeoutMs: { min: 1000, max: 300_000 },
  queryTimeoutMs: { min: 0, max: 86_400_000 },
  selectTopCount: { min: 1, max: 1_000_000 },
  previewRowLimit: { min: 100, max: 1_000_000 },
  historyLimit: { min: 10, max: 100_000 },
} as const;
type LimitedKey = keyof typeof SETTING_LIMITS;

export const ZOOM_STEPS = [0.8, 0.9, 1, 1.1, 1.25, 1.5] as const;
export const HISTORY_LIMIT_OPTIONS = [100, 500, 1000, 5000] as const;

export const MONO_FONT_STACK = 'ui-monospace, "SF Mono", "JetBrains Mono Variable", Menlo, monospace';

export const FormattingSchema = z.object({
  keywordCase: z.enum(['upper', 'lower', 'preserve']).default('upper'),
  indent: z.union([z.literal(2), z.literal(4)]).default(4),
  tabs: z.boolean().default(false),
});

export const SettingsSchema = z.object({
  version: z.literal(SETTINGS_VERSION).default(SETTINGS_VERSION),
  theme: z.enum(['system', 'dark', 'light']).default('system'),
  editorFontFamily: z.string().trim().min(1).max(300).default(MONO_FONT_STACK),
  editorFontSize: z
    .number()
    .int()
    .min(SETTING_LIMITS.editorFontSize.min)
    .max(SETTING_LIMITS.editorFontSize.max)
    .default(13),
  gridDensity: z.enum(['compact', 'comfortable']).default('compact'),
  appZoom: z.number().min(SETTING_LIMITS.appZoom.min).max(SETTING_LIMITS.appZoom.max).default(1),
  /** Defaults for NEW connection profiles; existing profiles keep their own values. */
  connectTimeoutMs: z
    .number()
    .int()
    .min(SETTING_LIMITS.connectTimeoutMs.min)
    .max(SETTING_LIMITS.connectTimeoutMs.max)
    .default(15_000),
  /** 0 = no timeout. */
  queryTimeoutMs: z
    .number()
    .int()
    .min(SETTING_LIMITS.queryTimeoutMs.min)
    .max(SETTING_LIMITS.queryTimeoutMs.max)
    .default(0),
  selectTopCount: z
    .number()
    .int()
    .min(SETTING_LIMITS.selectTopCount.min)
    .max(SETTING_LIMITS.selectTopCount.max)
    .default(1000),
  previewRowLimit: z
    .number()
    .int()
    .min(SETTING_LIMITS.previewRowLimit.min)
    .max(SETTING_LIMITS.previewRowLimit.max)
    .default(10_000),
  formatting: FormattingSchema.default(FormattingSchema.parse({})),
  confirmProductionExecution: z.boolean().default(true),
  /** Query history is opt-in. */
  historyEnabled: z.boolean().default(false),
  historyLimit: z
    .number()
    .int()
    .min(SETTING_LIMITS.historyLimit.min)
    .max(SETTING_LIMITS.historyLimit.max)
    .default(1000),
  /** Persisting unsaved SQL text is opt-in. */
  restoreUnsavedText: z.boolean().default(false),
});

export type Settings = z.output<typeof SettingsSchema>;
export type ThemePreference = Settings['theme'];

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze(SettingsSchema.parse({}));

const _PatchDeclared = SettingsSchema.omit({ version: true, formatting: true })
  .partial()
  .extend({ formatting: FormattingSchema.partial().optional() })
  .strict();

/** Removes `.default()` so an absent key stays absent (zod 4 applies defaults inside `.optional()`). */
function withoutDefault<T extends z.ZodType>(field: T): z.ZodType {
  const inner = field as unknown as { def: { type: string; innerType?: z.ZodType } };
  return inner.def.type === 'default' && inner.def.innerType ? withoutDefault(inner.def.innerType) : field;
}

/**
 * A patch only contains the keys the caller sent. (Deriving it with `.partial()` alone would fill
 * every omitted setting, and the nested formatting fields, with its default and reset them on merge.)
 */
export const SettingsPatchSchema = z
  .object({
    ...Object.fromEntries(
      Object.entries(SettingsSchema.omit({ version: true, formatting: true }).shape).map(([k, f]) => [
        k,
        withoutDefault(f).optional(),
      ]),
    ),
    formatting: z
      .object(
        Object.fromEntries(Object.entries(FormattingSchema.shape).map(([k, f]) => [k, withoutDefault(f).optional()])),
      )
      .optional(),
  })
  .strict() as unknown as typeof _PatchDeclared;
export type SettingsPatch = z.input<typeof SettingsPatchSchema>;

/** Applies a validated patch. Pure; returns a new object. */
export function mergeSettings(current: Settings, patch: z.output<typeof SettingsPatchSchema>): Settings {
  const defined = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  return SettingsSchema.parse({
    ...current,
    ...defined,
    formatting: { ...current.formatting, ...stripUndefined(patch.formatting ?? {}) },
  });
}

/** Next/previous ZOOM_STEPS value from `current` (0 resets to 100%). */
export function stepZoom(current: number, direction: 1 | -1 | 0): number {
  if (direction === 0) return 1;
  const steps = ZOOM_STEPS as readonly number[];
  const next = direction === 1 ? steps.find((z) => z > current + 1e-6) : steps.findLast((z) => z < current - 1e-6);
  return next ?? current;
}

/** Clamps a finite number into the setting's range (integers rounded; zoom snapped to 0.05). */
function clampLimited(key: LimitedKey, value: unknown): unknown {
  if (typeof value !== 'number' || !Number.isFinite(value)) return value;
  const { min, max } = SETTING_LIMITS[key];
  const stepped = key === 'appZoom' ? Math.round(value * 20) / 20 : Math.round(value);
  return Math.min(max, Math.max(min, stepped));
}

/**
 * Coerces stored (possibly older/partial/corrupt) data into the current settings. Valid fields are
 * kept, out-of-range numbers are clamped, unknown keys and invalid values fall back to defaults.
 * Handles every earlier version: the shape is a superset, so migration is clamp + drop.
 */
export function migrateSettings(raw: unknown): Settings {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ...DEFAULT_SETTINGS };
  const shape = SettingsSchema.shape;
  const result: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'version' || !(key in shape)) continue;
    const candidate = key in SETTING_LIMITS ? clampLimited(key as LimitedKey, value) : value;
    const field = shape[key as keyof typeof shape].safeParse(candidate);
    if (field.success) result[key] = field.data;
  }
  if ('formatting' in raw && typeof raw.formatting === 'object' && raw.formatting) {
    const formatting: Record<string, unknown> = { ...DEFAULT_SETTINGS.formatting };
    for (const [key, value] of Object.entries(raw.formatting)) {
      const field = FormattingSchema.shape[key as keyof typeof FormattingSchema.shape]?.safeParse(value);
      if (field?.success) formatting[key] = field.data;
    }
    result.formatting = formatting;
  }
  return SettingsSchema.parse({ ...result, version: SETTINGS_VERSION });
}

function stripUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

// ---- channels -------------------------------------------------------------------------------

export const settingsGet = defineInvoke('settings:get', z.undefined(), output<Settings>());

export const settingsUpdate = defineInvoke('settings:update', SettingsPatchSchema, output<Settings>());

export const settingsChanged = defineEvent('settings:changed', payload<Settings>());
