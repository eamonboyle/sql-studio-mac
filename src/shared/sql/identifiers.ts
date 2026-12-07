/** T-SQL identifier / literal quoting helpers. Pure and isomorphic. */

export function quoteIdentifier(name: string): string {
  return `[${name.replaceAll(']', ']]')}]`;
}

/** [db].[schema].[name]; db omitted when undefined/empty. */
export function qualifiedName(schema: string, name: string, db?: string): string {
  const parts = [schema, name].map(quoteIdentifier);
  if (db) parts.unshift(quoteIdentifier(db));
  return parts.join('.');
}

/** N'...' literal with single quotes doubled. */
export function quoteString(s: string): string {
  return `N'${s.replaceAll("'", "''")}'`;
}

/** Inverse of quoteIdentifier; also accepts "double quoted" identifiers. Unquoted input is returned as-is. */
export function unquoteIdentifier(s: string): string {
  const t = s.trim();
  if (t.length >= 2 && t.startsWith('[') && t.endsWith(']')) return t.slice(1, -1).replaceAll(']]', ']');
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) return t.slice(1, -1).replaceAll('""', '"');
  return t;
}
