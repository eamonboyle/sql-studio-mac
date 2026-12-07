/**
 * Parameter defaults from a module definition. sys.parameters.has_default_value is only populated
 * for CLR modules, so for T-SQL procedures/functions the header is parsed: `@p type [= default]
 * [OUT|OUTPUT|READONLY]`, stopping at the first top-level AS / RETURNS / WITH / FOR. Comments and string
 * literals are skipped. Pure; returns lower-cased parameter name → default expression text.
 */

interface Token {
  text: string;
  start: number;
  end: number;
}

function tokenize(s: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i]!;
    if (/\s/.test(c)) {
      i++;
    } else if (s.startsWith('--', i)) {
      const nl = s.indexOf('\n', i);
      i = nl < 0 ? s.length : nl + 1;
    } else if (s.startsWith('/*', i)) {
      let depth = 1;
      i += 2;
      while (i < s.length && depth > 0) {
        if (s.startsWith('/*', i)) {
          depth++;
          i += 2;
        } else if (s.startsWith('*/', i)) {
          depth--;
          i += 2;
        } else i++;
      }
    } else if (c === "'" || ((c === 'N' || c === 'n') && s[i + 1] === "'")) {
      const start = i;
      i += c === "'" ? 1 : 2;
      while (i < s.length) {
        if (s[i] === "'" && s[i + 1] === "'") i += 2;
        else if (s[i] === "'") {
          i++;
          break;
        } else i++;
      }
      tokens.push({ text: s.slice(start, i), start, end: i });
    } else if (c === '[' || c === '"') {
      const close = c === '[' ? ']' : '"';
      const start = i++;
      while (i < s.length) {
        if (s[i] === close && s[i + 1] === close) i += 2;
        else if (s[i] === close) {
          i++;
          break;
        } else i++;
      }
      tokens.push({ text: s.slice(start, i), start, end: i });
    } else if (/[\w@#$]/.test(c)) {
      const start = i;
      while (i < s.length && /[\w@#$.]/.test(s[i]!)) i++;
      tokens.push({ text: s.slice(start, i), start, end: i });
    } else {
      tokens.push({ text: c, start: i, end: i + 1 });
      i++;
    }
  }
  return tokens;
}

const KINDS = new Set(['PROC', 'PROCEDURE', 'FUNCTION']);
const HEADER_END = new Set(['AS', 'RETURNS', 'WITH', 'FOR']);
const TRAILING = new Set(['OUT', 'OUTPUT', 'READONLY']);

export function parseParameterDefaults(definition: string): Map<string, string> {
  const defaults = new Map<string, string>();
  const tokens = tokenize(definition);
  const kindAt = tokens.findIndex((t) => KINDS.has(t.text.toUpperCase()));
  if (kindAt < 0) return defaults;

  let depth = 0;
  let current: { name: string; eqEnd?: number; valueEnd?: number; depth: number; done?: boolean } | undefined;
  const finish = () => {
    if (current?.eqEnd !== undefined && current.valueEnd !== undefined) {
      const text = definition.slice(current.eqEnd, current.valueEnd).trim();
      if (text) defaults.set(current.name.toLowerCase(), text);
    }
    current = undefined;
  };

  for (let i = kindAt + 2; i < tokens.length; i++) {
    const t = tokens[i]!;
    const upper = t.text.toUpperCase();
    if (depth === 0 && HEADER_END.has(upper)) break;
    if (t.text === '(') {
      depth++;
      continue;
    }
    if (t.text === ')') {
      if (current && depth === current.depth) finish();
      depth--;
      if (depth < 0) break;
      continue;
    }
    if (t.text.startsWith('@') && (!current || depth === current.depth) && depth <= 1) {
      if (current) finish();
      current = { name: t.text, depth };
      continue;
    }
    if (!current) continue;
    if (t.text === ',' && depth === current.depth) {
      finish();
      continue;
    }
    if (t.text === '=' && depth === current.depth && current.eqEnd === undefined) {
      current.eqEnd = t.end;
      continue;
    }
    if (depth === current.depth && TRAILING.has(upper)) current.done = true;
    else if (current.eqEnd !== undefined && !current.done) current.valueEnd = t.end;
  }
  finish();
  return defaults;
}
