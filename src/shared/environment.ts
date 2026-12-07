/**
 * Environment identification (the "context rail"). Isomorphic.
 * Colors live in tokens.css as --env-* variables; components must use envColor() rather than hex.
 */
import { z } from 'zod';

export const ENVIRONMENT_KINDS = ['local', 'development', 'staging', 'production', 'custom'] as const;
export const EnvironmentKindSchema = z.enum(ENVIRONMENT_KINDS);
export type EnvironmentKind = z.infer<typeof EnvironmentKindSchema>;

export const ENVIRONMENT_LABELS: Readonly<Record<EnvironmentKind, string>> = Object.freeze({
  local: 'Local',
  development: 'Development',
  staging: 'Staging',
  production: 'Production',
  custom: 'Custom',
});

export const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** CSS custom property name for an environment kind, e.g. '--env-production'. */
export function envColorVar(kind: EnvironmentKind): `--env-${EnvironmentKind}` {
  return `--env-${kind}`;
}

/**
 * CSS color value for an environment. Custom environments use the user's hex when valid,
 * otherwise fall back to the neutral 'local' color.
 */
export function envColor(kind: EnvironmentKind, custom?: string): string {
  if (kind === 'custom') {
    return custom && HEX_COLOR.test(custom) ? custom : `var(${envColorVar('local')})`;
  }
  return `var(${envColorVar(kind)})`;
}

export function isProduction(kind: EnvironmentKind | undefined | null): boolean {
  return kind === 'production';
}
