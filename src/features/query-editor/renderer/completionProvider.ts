/**
 * T-SQL autocomplete: keywords and built-in functions always; databases, schemas, tables, views,
 * procedures, functions and synonyms from the explorer's cached metadata for the tab's connected
 * profile + database; columns after `alias.` / `table.` / `schema.table.` when the qualifier
 * resolves to exactly one table in the current statement. Metadata is fetched once per context
 * (metadataCache.ts) and never per keystroke; nothing here connects to a server.
 */
import { useConnectionsStore } from '@features/connections/renderer';
import { useSettingsStore } from '@features/settings/renderer';
import type { CompletionItems, CompletionObject } from '@features/database-explorer/contracts';
import { formatSqlType } from '@shared/sql/scripts';
import { TSQL_FUNCTIONS, TSQL_KEYWORDS } from '@shared/sql/keywords';
import {
  endsInsideCommentOrString,
  identifier,
  qualifierBeforeCursor,
  resolveQualifier,
  statementAt,
} from './completion';
import { tabIdOfModel } from './documents';
import { getColumns, getCompletionItems, getDatabases } from './metadataCache';
import { monaco, TSQL_LANGUAGE_ID } from './monaco';
import { getTab } from './tabsStore';
import { TSQL_EXTRA_KEYWORDS, TSQL_TYPES } from './tsqlLanguage';

const { CompletionItemKind: Kind } = monaco.languages;

/** Characters of context around the cursor considered for statement/alias resolution. */
const WINDOW_BEFORE = 20_000;
const WINDOW_AFTER = 5_000;

const SORT = { column: '0', object: '1', schema: '2', keyword: '3', function: '4', database: '5' } as const;

interface Context {
  profileId: string;
  /** Tab database, else the profile's default database; unknown -> only database names. */
  database?: string;
}

function contextFor(model: monaco.editor.ITextModel): Context | undefined {
  const tabId = tabIdOfModel(model);
  const tab = tabId ? getTab(tabId) : undefined;
  if (!tab?.profileId) return undefined;
  const connections = useConnectionsStore.getState();
  if (connections.statuses[tab.profileId]?.state !== 'connected') return undefined;
  const profile = connections.profiles.find((p) => p.id === tab.profileId);
  return { profileId: tab.profileId, database: tab.database ?? profile?.defaultDatabase };
}

/** Kicks off the one-time metadata fetch for a tab's context (called when the context is set). */
export function prefetchCompletion(profileId: string | undefined, database: string | undefined): void {
  if (!profileId || useConnectionsStore.getState().statuses[profileId]?.state !== 'connected') return;
  void getDatabases(profileId);
  if (database) void getCompletionItems(profileId, database);
}

function keywordCase(word: string): string {
  return useSettingsStore.getState().settings.formatting.keywordCase === 'lower' ? word.toLowerCase() : word;
}

type Suggestion = monaco.languages.CompletionItem;

function keywordItems(range: monaco.IRange): Suggestion[] {
  const words = new Set([...TSQL_KEYWORDS, ...TSQL_EXTRA_KEYWORDS, ...TSQL_TYPES]);
  return [
    ...[...words].map((k) => ({
      label: keywordCase(k),
      kind: Kind.Keyword,
      insertText: keywordCase(k),
      sortText: SORT.keyword + k,
      range,
    })),
    ...TSQL_FUNCTIONS.map((f) => ({
      label: keywordCase(f),
      kind: Kind.Function,
      insertText: keywordCase(f),
      detail: 'Built-in function',
      sortText: SORT.function + f,
      range,
    })),
  ];
}

const OBJECT_KINDS = [
  ['tables', Kind.Struct, 'Table'],
  ['views', Kind.Interface, 'View'],
  ['procedures', Kind.Method, 'Procedure'],
  ['functions', Kind.Function, 'Function'],
  ['synonyms', Kind.Reference, 'Synonym'],
] as const;

function objectItems(items: CompletionItems, range: monaco.IRange, schema?: string): Suggestion[] {
  const out: Suggestion[] = [];
  for (const [key, kind, label] of OBJECT_KINDS) {
    for (const obj of items[key] as CompletionObject[]) {
      if (schema && obj.schema.toLowerCase() !== schema.toLowerCase()) continue;
      const qualified =
        schema || obj.schema.toLowerCase() === 'dbo'
          ? identifier(obj.name)
          : `${identifier(obj.schema)}.${identifier(obj.name)}`;
      out.push({
        label: { label: obj.name, description: `${label} in ${obj.schema}` },
        kind,
        insertText: qualified,
        filterText: obj.name,
        sortText: SORT.object + obj.name,
        range,
      });
    }
  }
  return out;
}

async function columnItems(
  ctx: Required<Context>,
  items: CompletionItems | null,
  parts: string[],
  statement: string,
  range: monaco.IRange,
): Promise<Suggestion[]> {
  let database = ctx.database;
  let schema: string | undefined;
  let name: string;
  if (parts.length === 1) {
    const ref = resolveQualifier(statement, parts[0]!);
    if (!ref) return [];
    name = ref.name;
    schema = ref.schema;
    if (ref.database) database = ref.database;
  } else {
    [schema, name] = parts.slice(-2) as [string, string];
    if (parts.length === 3) database = parts[0]!;
  }
  if (!schema) {
    if (!items) return [];
    const candidates = [...items.tables, ...items.views].filter((o) => o.name.toLowerCase() === name.toLowerCase());
    const dbo = candidates.find((o) => o.schema.toLowerCase() === 'dbo');
    const only = candidates.length === 1 ? candidates[0] : dbo;
    if (!only) return [];
    schema = only.schema;
  }
  const columns = await getColumns(ctx.profileId, database, schema, name);
  return (columns ?? []).map((c) => ({
    label: { label: c.name, description: formatSqlType(c) + (c.isNullable ? ' null' : '') },
    kind: Kind.Field,
    insertText: identifier(c.name),
    filterText: c.name,
    sortText: SORT.column + String(c.columnId).padStart(5, '0'),
    range,
  }));
}

async function provide(model: monaco.editor.ITextModel, position: monaco.Position): Promise<Suggestion[]> {
  const word = model.getWordUntilPosition(position);
  const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
  const offset = model.getOffsetAt(position);
  const windowStart = Math.max(0, offset - WINDOW_BEFORE);
  const text = model.getValueInRange(
    monaco.Range.fromPositions(model.getPositionAt(windowStart), model.getPositionAt(offset + WINDOW_AFTER)),
  );
  const cursor = offset - windowStart;
  // Inside a comment or string literal: no suggestions.
  if (endsInsideCommentOrString(text.slice(0, cursor))) return [];

  const ctx = contextFor(model);
  const lineBefore = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
  const parts = qualifierBeforeCursor(lineBefore);
  const items = ctx?.database ? await getCompletionItems(ctx.profileId, ctx.database) : null;

  if (parts) {
    if (!ctx?.database) return [];
    const statement = statementAt(text, cursor);
    const columns = await columnItems(
      { profileId: ctx.profileId, database: ctx.database },
      items,
      parts,
      statement,
      range,
    );
    const schemaObjects =
      parts.length === 1 && items?.schemas.some((s) => s.toLowerCase() === parts[0]!.toLowerCase())
        ? objectItems(items, range, parts[0])
        : [];
    return [...columns, ...schemaObjects];
  }

  const out = keywordItems(range);
  if (ctx && items) {
    out.push(...objectItems(items, range));
    out.push(
      ...items.schemas.map((s) => ({
        label: { label: s, description: 'Schema' },
        kind: Kind.Module,
        insertText: identifier(s),
        filterText: s,
        sortText: SORT.schema + s,
        range,
      })),
    );
  }
  if (ctx) {
    const databases = await getDatabases(ctx.profileId);
    out.push(
      ...(databases ?? []).map((d) => ({
        label: { label: d.name, description: 'Database' },
        kind: Kind.Folder,
        insertText: identifier(d.name),
        filterText: d.name,
        sortText: SORT.database + d.name,
        range,
      })),
    );
  }
  return out;
}

let registered: monaco.IDisposable | undefined;

/** Registers the provider once for the 'tsql' language. */
export function registerCompletion(): void {
  registered ??= monaco.languages.registerCompletionItemProvider(TSQL_LANGUAGE_ID, {
    triggerCharacters: ['.'],
    async provideCompletionItems(model, position) {
      try {
        return { suggestions: await provide(model, position) };
      } catch (err) {
        console.error('Autocomplete failed', err);
        return { suggestions: [] };
      }
    },
  });
}
