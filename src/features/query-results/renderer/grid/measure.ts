import { APPROX_MEASURE, type TextMeasure } from '../model/widths';

let cached: TextMeasure | null = null;

/**
 * Text measurement in the grid's real fonts via a hidden DOM probe (canvas can't resolve the
 * `ui-monospace` / `-apple-system` keywords). Falls back to an approximation without layout.
 */
export function gridTextMeasure(): TextMeasure {
  if (cached) return cached;
  if (typeof document === 'undefined' || !document.body) return APPROX_MEASURE;
  const probe = document.createElement('span');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText =
    'position:absolute;left:-10000px;top:0;visibility:hidden;white-space:pre;font-size:12px;letter-spacing:normal;';
  document.body.appendChild(probe);
  probe.style.fontFamily = 'var(--mono-font)';
  probe.style.fontWeight = '400';
  probe.textContent = '0'.repeat(100);
  const charWidth = probe.getBoundingClientRect().width / 100;
  if (!charWidth) {
    probe.remove();
    return APPROX_MEASURE;
  }
  probe.style.fontFamily = 'var(--ui-font)';
  probe.style.fontWeight = '500';
  const headerCache = new Map<string, number>();
  cached = {
    mono: (chars) => chars * charWidth,
    header: (text) => {
      let w = headerCache.get(text);
      if (w === undefined) {
        probe.textContent = text;
        w = probe.getBoundingClientRect().width;
        headerCache.set(text, w);
      }
      return w;
    },
  };
  return cached;
}
