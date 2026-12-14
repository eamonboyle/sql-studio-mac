/**
 * Lightweight, regex-based SQL context for autocomplete. Not a parser: it only needs to answer
 * "what is before the cursor's dot?" and "which table does this alias name?" for the statement
 * around the cursor. Anything it can't resolve reliably returns undefined (no column guesses).
 */
import { TSQL_KEYWORDS } from '@shared/sql/keywords';
import { TSQL_EXTRA_KEYWORDS } from './tsqlLanguage';

const PART = String.raw`(?:\[(?:[^\]]|\]\])+\]|"(?:[^"]|"")+"|[A-Za-z_@#$][\w@#$]*)`;
const NAME = String.raw`${PART}(?:\s*\.\s*${PART}){0,3}`;
// Match backwards from the cursor, not forwards from every possible start of a long word.
const QUALIFIER = new RegExp(String.raw`(?<=(${PART}(?:\.${PART})*)\.[\w@#$]*)$`);

const RESERVED = new Set([...TSQL_KEYWORDS, ...TSQL_EXTRA_KEYWORDS].map((k) => k.toUpperCase()));

/** Strips [..] / ".." quoting and un-doubles escapes. */
export function unquotePart(part: string): string {
  const p = part.trim();
  if (p.startsWith('[') && p.endsWith(']')) return p.slice(1, -1).replace(/\]\]/g, ']');
  if (p.startsWith('"') && p.endsWith('"')) return p.slice(1, -1).replace(/""/g, '"');
  return p;
}

/** Splits a multi-part name on dots outside quotes: `[a.b].c` -> ['a.b', 'c']. */
export function splitName(name: string): string[] {
  const parts = name.match(new RegExp(PART, 'g')) ?? [];
  return parts.map(unquotePart);
}

export interface TableRef {
  database?: string;
  schema?: string;
  name: string;
  alias?: string;
}

/** Replaces comments and string literals with spaces (offsets preserved) so regexes don't match inside them. */
export function maskCommentsAndStrings(sql: string): string {
  return sql.replace(/--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|N?'(?:[^']|'')*(?:'|$)/g, (m) => m.replace(/[^\n]/g, ' '));
}

/** True when the end of `text` is inside a -- comment, an unclosed block comment or an unclosed string. */
export function endsInsideCommentOrString(text: string): boolean {
  let last: RegExpMatchArray | undefined;
  for (const m of text.matchAll(/--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|N?'(?:[^']|'')*(?:'|$)/g)) last = m;
  if (!last || (last.index ?? 0) + last[0].length !== text.length) return false;
  const token = last[0];
  if (token.startsWith('--')) return true;
  if (token.startsWith('/*')) return !token.endsWith('*/') || token.length < 4;
  return token.length < 2 || !token.endsWith("'") || /^N?'$/.test(token);
}

/** Text of the statement containing `offset`: bounded by `;` and GO lines (outside comments/strings). */
export function statementAt(sql: string, offset: number): string {
  const masked = maskCommentsAndStrings(sql);
  const boundary = /;|^[ \t]*go(?:[ \t]+\d+)?[ \t]*$/gim;
  let start = 0;
  let end = sql.length;
  for (const m of masked.matchAll(boundary)) {
    const at = m.index;
    if (at < offset) start = at + m[0].length;
    else {
      end = at;
      break;
    }
  }
  return sql.slice(start, end);
}

/** Table references introduced by FROM / JOIN / UPDATE / INTO / APPLY (and comma joins after them). */
export function tableReferences(statement: string): TableRef[] {
  const masked = maskCommentsAndStrings(statement);
  const intro = new RegExp(String.raw`\b(?:FROM|JOIN|UPDATE|INTO|APPLY)\s+(${NAME})`, 'gi');
  const comma = new RegExp(String.raw`\s*,\s*(${NAME})`, 'y');
  // Alias is matched separately (sticky) so a following keyword such as JOIN is never consumed.
  const alias = new RegExp(String.raw`\s+(?:AS\s+)?(${PART})`, 'iy');
  const refs: TableRef[] = [];

  const add = (nameText: string, at: number): number => {
    alias.lastIndex = at;
    const a = alias.exec(masked);
    const aliasText = a && !RESERVED.has(a[1]!.toUpperCase()) ? a[1] : undefined;
    const parts = splitName(nameText);
    const name = parts.pop();
    if (name && !name.startsWith('@')) {
      const schema = parts.pop();
      const database = parts.pop();
      refs.push({
        name,
        ...(schema ? { schema } : {}),
        ...(database ? { database } : {}),
        ...(aliasText ? { alias: unquotePart(aliasText) } : {}),
      });
    }
    return aliasText && a ? at + a[0].length : at;
  };

  for (let m = intro.exec(masked); m; m = intro.exec(masked)) {
    let at = add(m[1]!, m.index + m[0].length);
    comma.lastIndex = at;
    for (let c = comma.exec(masked); c; c = comma.exec(masked)) {
      at = add(c[1]!, c.index + c[0].length);
      comma.lastIndex = at;
    }
    intro.lastIndex = at;
  }
  return refs;
}

/** The table an alias (or bare table name) refers to in `statement`, or undefined if ambiguous/unknown. */
export function resolveQualifier(statement: string, qualifier: string): TableRef | undefined {
  const q = qualifier.toLowerCase();
  const refs = tableReferences(statement);
  const byAlias = refs.filter((r) => r.alias?.toLowerCase() === q);
  if (byAlias.length === 1) return byAlias[0];
  if (byAlias.length > 1) return undefined;
  const byName = refs.filter((r) => !r.alias && r.name.toLowerCase() === q);
  if (byName.length >= 1 && new Set(byName.map((r) => `${r.schema ?? ''}.${r.name}`.toLowerCase())).size === 1) {
    return byName[0];
  }
  // `Orders.` also works when the table has an alias but is referenced by name.
  const named = refs.filter((r) => r.name.toLowerCase() === q);
  return named.length === 1 ? named[0] : undefined;
}

/** Dotted name immediately before the cursor, e.g. `o.` -> ['o'], `dbo.Orders.Na` -> ['dbo','Orders']. */
export function qualifierBeforeCursor(lineBeforeCursor: string): string[] | undefined {
  const m = QUALIFIER.exec(lineBeforeCursor);
  return m ? splitName(m[1]!) : undefined;
}

/** True when `name` must be bracket-quoted to be used as an identifier. */
export function needsQuoting(name: string): boolean {
  return !/^[A-Za-z_][\w@#$]*$/.test(name) || RESERVED.has(name.toUpperCase());
}

export function identifier(name: string): string {
  return needsQuoting(name) ? `[${name.replace(/\]/g, ']]')}]` : name;
}
