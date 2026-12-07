# schema-inspector

Compact object inspector (brief §8), docked as a resizable pane right of the editor/results, below the tab strip and toolbar.

| Path | What |
|---|---|
| `contracts.ts` | `inspector:table`, `inspector:routine` + `TableDetails`, `RoutineDetails`, `InspectorColumn`, ... |
| `main/catalog.ts` | catalog SQL (columns + identity/default/computed/collation, FK columns, indexes, constraints, triggers, modules, parameters) + mapping |
| `main/inspector.ts` | `loadTable`, `loadRoutine` — cached through database-explorer's `ExplorerMetadata` (profile + database, cleared on refresh/disconnect) |
| `main/params.ts` | `parseParameterDefaults(definition)` — T-SQL modules don't record defaults in sys.parameters |
| `renderer/InspectorPanel.tsx` · `DefinitionEditor.tsx` · `grid.tsx` · `inspectorStore.ts` | UI |

## Channels
- `inspector:table {profileId, database, schema, name}` → `TableDetails | null` (null when not a table/view or not
  visible). Columns: `ColumnMeta` + PK, FK refs (`[schema].[table].column` per constraint), identity seed/increment,
  default (name + definition), computed definition + persisted, collation, alias type. Indexes: type, unique, PK,
  unique constraint, disabled, filter, key columns in order with ASC/DESC, included columns. Foreign keys:
  multi-column, referenced object/columns, on delete/update, disabled/not trusted. Constraints: PK, UNIQUE, CHECK,
  DEFAULT with definitions. Triggers: events, instead of, disabled.
- `inspector:routine {…}` → `RoutineDetails`: `type`, `definition | null`, `definitionUnavailableReason`
  (`encrypted` when `OBJECTPROPERTY(id,'IsEncrypted')=1`, `permission` when the object is visible but its definition
  is NULL, `not_found` when the login can't see it at all), parameters (`ParamMeta` + direction IN/INOUT, parsed
  default, alias type, readonly), `returnType` (scalar: formatted type, TVF: `TABLE`). Also used for view
  definitions and by the explorer's Script as EXECUTE/ALTER.

Objects are resolved with `OBJECT_ID(@qualified)` (bracket-quoted parameter value). Definitions are never invented.

Note: SQL Server hides an object entirely from a principal with `DENY VIEW DEFINITION` (even with EXECUTE), so
the fixture's `usp_WithParams` reads as `not_found` for `sqlstudio_limited`; `permission` is what a login gets for
objects it can see but not script (e.g. `sales.vw_Summary`, or a procedure it may EXECUTE). The UI says "doesn't
exist, or you don't have permission to see it" for `not_found`.

## UI
- Opened from the explorer (double-click / Enter on a table, view, procedure or function; View columns / indexes /
  definition / parameters). `openInspector(target, tab)` from `@features/schema-inspector/renderer`;
  `<InspectorPanel />` is mounted by the workspace layout (`Workspace.tsx`) in a pane right of the editor/results:
  default 45% of that area, min 360 px, resizable; the share is persisted as `layout.inspectorRatio`. Esc (or the
  close button) closes it and returns focus; F6 includes it in the pane cycle while open.
- The Columns view hides Identity/Default/Computed when no column uses them, and Length/Precision live in the type
  text (`varchar(20)`, `decimal(12,2)`), so the docked pane rarely needs a horizontal scrollbar.
- Tabs: tables Columns | Indexes | Foreign keys | Constraints | Triggers; views add Definition (and have no
  Foreign keys/Constraints); procedures/functions Definition | Parameters. Counts appear after load.
- Dense tables (not the results grid); SQL fragments (types, defaults, computed, filters) in mono 11px.
- Definition: read-only Monaco on its own model (`monaco`, `TSQL_LANGUAGE_ID` from the query editor); Copy and
  Open in editor (`openQueryTab`, never executed). Unavailable definitions show a clear reason.
- Esc closes and returns focus to where it came from.

## Verify
`corepack pnpm vitest run --project unit src/features/schema-inspector` ·
`corepack pnpm vitest run --project integration tests/integration/schema-inspector.test.ts` ·
`corepack pnpm test:e2e -- tests/e2e/explorer.spec.ts`.
