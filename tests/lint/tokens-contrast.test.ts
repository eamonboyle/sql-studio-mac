/**
 * Design-token contrast guard: text that carries information must stay readable (WCAG AA 4.5:1)
 * on every surface it is drawn on, in both themes. Parses tokens.css directly.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

type Rgb = [number, number, number];
type Theme = Record<string, string>;

const css = readFileSync(join(__dirname, '../../src/app/renderer/styles/tokens.css'), 'utf8');

function block(selector: string): Theme {
  const start = css.indexOf(selector);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

function parse(value: string): { rgb: Rgb; alpha: number } {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const n = parseInt(hex[1]!, 16);
    return { rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255], alpha: 1 };
  }
  const rgb = /^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/.exec(value);
  if (rgb) return { rgb: [+rgb[1]!, +rgb[2]!, +rgb[3]!], alpha: +rgb[4]! };
  throw new Error(`Unsupported color ${value}`);
}

function over(color: string, base: Rgb): Rgb {
  const { rgb, alpha } = parse(color);
  return rgb.map((c, i) => c * alpha + base[i]! * (1 - alpha)) as Rgb;
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const dark = block(":root[data-theme='dark']");
const themes: Record<string, Theme> = { dark, light: { ...dark, ...block(":root[data-theme='light']") } };

function surfaces(t: Theme): Record<string, Rgb> {
  const solid = (name: string) => parse(t[name]!).rgb;
  return {
    app: solid('bg-app'),
    sidebar: solid('bg-sidebar'),
    raised: solid('bg-raised'),
    input: solid('bg-input'),
    hover: solid('bg-hover'),
    'selected row (app)': over(t['bg-selected']!, solid('bg-app')),
    'selected row (sidebar)': over(t['bg-selected']!, solid('bg-sidebar')),
  };
}

describe.each(Object.entries(themes))('%s theme tokens', (_name, t) => {
  const bgs = surfaces(t);
  const failures = (tokens: string[], min: number, on: Record<string, Rgb>) =>
    tokens.flatMap((token) =>
      Object.entries(on)
        .map(([surface, bg]) => ({ token, surface, ratio: +contrast(parse(t[token]!).rgb, bg).toFixed(2) }))
        .filter((r) => r.ratio < min),
    );

  it('keeps informational text at 4.5:1 or more on every surface', () => {
    expect(failures(['text-primary', 'text-secondary', 'text-tertiary'], 4.5, bgs)).toEqual([]);
  });

  it('keeps intent colors used as text at 4.5:1 or more on the main surfaces', () => {
    const { app, sidebar, raised } = bgs;
    expect(
      failures(['accent', 'error', 'warning', 'success'], 4.5, { app: app!, sidebar: sidebar!, raised: raised! }),
    ).toEqual([]);
  });

  it('keeps faint (decorative) text and code comments distinguishable', () => {
    expect(failures(['text-faint'], 3, bgs)).toEqual([]);
    expect(failures(['syntax-comment'], 4.5, { app: bgs.app!, line: parse(t['editor-line-highlight']!).rgb })).toEqual(
      [],
    );
  });
});
