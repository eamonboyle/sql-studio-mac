# database-explorer

Owns the explorer sidebar: the lazy, virtualised object tree under each connected profile, the
per-database object filter, context menus, and the cached catalog-metadata service that
schema-inspector (and the editor's autocomplete) reuse.

| Path | What |
|---|---|
| `contracts.ts` | `explorer:*` channels + types (`DatabaseInfo`, `ExplorerObject`, `ColumnNode`, `KeyNode`, `IndexNode`, `TriggerNode`, `ParameterNode`, `SearchResult`, `CompletionItems`) |
| `main/catalog.ts` | catalog SQL (sys.databases/schemas/tables/views/procedures/objects/synonyms/columns/types/indexes/index_columns/key_constraints/foreign_keys/foreign_key_columns/triggers/trigger_events/parameters/default_constraints) + row → model mapping, `escapeLike` |
| `main/metadata.ts` | `ExplorerMetadata` (cached queries) + `MetadataCache` (profile → database → key, in-flight sharing, no cached failures) |
| `main/index.ts` | `registerDatabaseExplorerIpc`, `getExplorerMetadata()` for other main features |
| `renderer/tree.ts` | pure tree model: node ids, `LoadRequest`s, `buildRows()` flattening (unit-tested incl. 5000 objects) |
| `renderer/explorerStore.ts` | loads per request key, expanded state, selection, filter text, notices |
| `renderer/DatabaseTree.tsx` · `TreeRow.tsx` · `TreeMenu.tsx` · `FilterBar.tsx` · `ExplorerPanel.tsx` | UI |
| `renderer/actions.ts` · `openQuery.ts` | context-menu actions (scripts → `openQueryTab`, clipboard, inspector) |

## Channels (all read-only, on the profile's serial metadata connection)
| Channel | Input | Output |
|---|---|---|
| `explorer:databases` | `{profileId}` | `DatabaseInfo[]` — `state` (ONLINE…), `accessible` (`HAS_DBACCESS=1` and ONLINE), `isSystem` (ids 1–4, distributor), `isSnapshot` + `sourceDatabase` (`source_database_id`), `compatibilityLevel` |
| `explorer:objects` | `{profileId, database, kind: tables\|views\|procedures\|functions\|synonyms\|schemas}` | `ExplorerObject[]` `{schema, name, objectId, type, baseObjectName?}` (functions = FN/IF/TF/FS/FT) |
| `explorer:children` | `{profileId, database, objectId, kind: columns\|keys\|indexes\|triggers\|parameters}` | `{kind, items}` |
| `explorer:search` | `{profileId, database, text, limit≤200}` | `{hits: SearchHit[], truncated}` — name or `schema.name` LIKE, wildcards escaped (`[`→`[[]`, `%`→`[%]`, `_`→`[_]`), exact → prefix → contains |
| `explorer:refresh` | `{profileId, database?}` | invalidates main's cache (one database or the whole profile) |
| `explorer:completionItems` | `{profileId, database}` | `CompletionItems` (see below) |
| `explorer:columns` | `{profileId, database, schema, name}` | `ColumnNode[]` (empty if not found / not visible) |

Rules: database scope via `runMetadataQuery(..., { database })` (USE on the metadata connection);
objects are addressed by `@objectId` or `OBJECT_ID(@qualified)` where `@qualified` is a
`qualifiedName()`-built **parameter value** — names are never concatenated into SQL. Requires
SQL Server 2017+ (`STRING_AGG`). Errors keep the SQL number: `USE` on a database the login can't
open → `permission_denied` (916), shown inline on that node with Retry.

Cache: per profile + database + key in main (`MetadataCache`), and per load key in the renderer, so
re-expanding never re-queries. Cleared by `explorer:refresh` (database / Databases / folder
"Refresh" menu items) and when the profile leaves the `connected` state (disconnect, error).

## Autocomplete metadata (for query-editor)
```ts
import { explorerCompletionItems, explorerColumns } from '@features/database-explorer/contracts';
const items = await ipc.invoke(explorerCompletionItems, { profileId, database });
// { schemas: string[], tables/views/procedures/synonyms: {schema,name}[], functions: {schema,name,tableValued}[] }
const cols = await ipc.invoke(explorerColumns, { profileId, database, schema: 'sales', name: 'Orders' });
// ColumnNode[] (ColumnMeta + columnId, isPrimaryKey, isForeignKey) — fetch per object on demand
```
Both are cached in main until refresh/disconnect: one cheap names-only query pair per database; columns are
never bulk-loaded. Use the editor tab's `profileId`/`database`; failures are `IpcClientError`s.

## Tree (renderer)
- `ConnectionList renderChildren` nests `DatabaseTree` under each connected, expanded profile.
  Databases (expanded by default) → System databases and Database snapshots folders (collapsed, like SSMS) → user databases → Tables / Views / Stored
  procedures / Functions / Synonyms → `schema.name` → Columns / Keys / Indexes / Triggers (tables;
  views: Columns / Indexes / Triggers) or Parameters (procedures/functions).
- Lazy: an expanded node with no data dispatches its `LoadRequest`; spinner row while loading, inline
  error row with Retry, counts on folders after load. Inaccessible/offline databases are muted with a
  lock + tooltip and can't expand.
- Virtualised: each profile's flattened rows use `@tanstack/react-virtual` against the explorer's scroll
  container (`scrollMargin` = the tree's offset), 22px rows, 12px indent.
- Keyboard: ↑/↓, ← (collapse / parent), → (expand / first child), Home/End, Enter (expand, or open
  the inspector for tables/views/procedures/functions), Esc closes the inspector. ↑/↓ also cross
  between connection rows and trees. Double-click a table/view/proc/function opens the inspector.
- Filter box: "Filter objects in <db>" follows the selected node's database; 150 ms debounce →
  `explorer:search`; hits replace that database's subtree (still expandable); Esc / × clears.
- Expanded state is kept in memory for the session (not persisted to workspace.json yet).

## Context menus (brief §7)
| Node | Items |
|---|---|
| Database | New query · Refresh · Copy name |
| Table / view | Select top N rows (N = `settings.selectTopCount`) · Select top 100 rows · View columns · View indexes · Script as SELECT · Script as INSERT/UPDATE (tables) · Copy name · Copy qualified name |
| Stored procedure | View definition · Script as EXECUTE · Script as ALTER · View parameters · Copy qualified name |
| Function | View definition · View parameters · Copy qualified name |
| Folders / Databases | Refresh · Synonyms / columns etc.: Copy name |

Scripts come from `@shared/sql/scripts` with bracket-quoted names and open in a new editable tab via
`openQueryTab` (`renderer/openQuery.ts`). Only "Select top N rows" passes `run: true` (a read-only
SELECT, like SSMS; the editor still applies production confirmation). INSERT/UPDATE/EXECUTE/ALTER are
never executed. Script as ALTER with no retrievable definition opens the inspector's explanation
instead. Clipboard uses `navigator.clipboard.writeText` (allowed by the `clipboard-sanitized-write` permission).

## Verify
`corepack pnpm vitest run --project unit src/features/database-explorer` ·
`corepack pnpm vitest run --project integration tests/integration/explorer.test.ts` ·
`corepack pnpm test:e2e -- tests/e2e/explorer.spec.ts` (screenshots `m3-*`).
