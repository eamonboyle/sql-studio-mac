/**
 * Exact comparison of decimal strings (bigint/decimal/numeric/money arrive as strings so no
 * precision is lost). Never converts through floating point for the final decision.
 */

const DECIMAL_RE = /^\s*([+-])?(\d*)(?:\.(\d*))?\s*$/;

interface ParsedDecimal {
  negative: boolean;
  /** Integer digits without leading zeros ('' for zero). */
  int: string;
  /** Fraction digits without trailing zeros. */
  frac: string;
}

export function parseDecimal(text: string): ParsedDecimal | null {
  const m = DECIMAL_RE.exec(text);
  if (!m) return null;
  const intRaw = m[2] ?? '';
  const fracRaw = m[3] ?? '';
  if (intRaw === '' && fracRaw === '') return null;
  const int = intRaw.replace(/^0+/, '');
  const frac = fracRaw.replace(/0+$/, '');
  const zero = int === '' && frac === '';
  return { negative: m[1] === '-' && !zero, int, frac };
}

export function isDecimalString(text: string): boolean {
  return parseDecimal(text) !== null;
}

function compareMagnitude(a: ParsedDecimal, b: ParsedDecimal): number {
  if (a.int.length !== b.int.length) return a.int.length < b.int.length ? -1 : 1;
  if (a.int !== b.int) return a.int < b.int ? -1 : 1;
  if (a.frac === b.frac) return 0;
  // Trailing zeros are stripped, so plain lexicographic order is numeric order ('5' > '45').
  return a.frac < b.frac ? -1 : 1;
}

/** -1 / 0 / 1. Non-decimal strings sort after decimals and compare as text among themselves. */
export function compareDecimalStrings(a: string, b: string): number {
  const pa = parseDecimal(a);
  const pb = parseDecimal(b);
  if (!pa || !pb) {
    if (pa) return -1;
    if (pb) return 1;
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (pa.negative !== pb.negative) return pa.negative ? -1 : 1;
  const mag = compareMagnitude(pa, pb);
  return pa.negative ? -mag : mag;
}
