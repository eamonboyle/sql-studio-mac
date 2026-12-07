import { MONO_FONT_STACK } from '../contracts';

export interface FontPreset {
  id: string;
  label: string;
  stack: string;
}

export const EDITOR_FONT_PRESETS: readonly FontPreset[] = [
  { id: 'system', label: 'System mono (SF Mono)', stack: MONO_FONT_STACK },
  { id: 'jetbrains', label: 'JetBrains Mono', stack: '"JetBrains Mono Variable", ui-monospace, monospace' },
  { id: 'menlo', label: 'Menlo', stack: 'Menlo, ui-monospace, monospace' },
];

export const CUSTOM_FONT_ID = 'custom';

export function presetForStack(stack: string): FontPreset | undefined {
  return EDITOR_FONT_PRESETS.find((p) => p.stack === stack);
}
