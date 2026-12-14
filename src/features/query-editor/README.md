# query-editor

Owns Monaco, query tabs, the query toolbar, formatting, autocomplete and SQL file open/save.

## Cross-feature API (`@features/query-editor/renderer`)
| Export | Use |
|---|---|
| `openQueryTab({ sql?, title?, profileId?, database?, run? }): string` | New tab after the active one, focused. Context defaults to the active tab's, else the explorer-selected *connected* profile. `run: true` is only for app-generated scripts (explorer "Select top N"); production confirmation still applies. |
| `revealEditorLine(tabId, line, column?)` | Activates the tab, moves the cursor, scrolls into view and flashes the line (Messages → error click). |
| `useTabsStore`, `useActiveTab`, `getActiveTab`, `QueryTab` | Tab metadata. SQL text lives in Monaco models, not the store. |
| `useExecutionSummary(tabId)`, `useTabStatus(tabId)`, `useEditorUiStore` | Status bar rows/duration, running state, cursor. |
| Shell wiring | `<TabStrip/>`, `<QueryToolbar/>`, `<SqlEditor/>`, `<EditorDialogs/>`, `startQueryEditor()` (bootstrap), `registerQueryEditorCommands()`. |

## Layout
- `renderer/tabsModel.ts` — pure tab reducers (add/remove/move/rename/duplicate/context). Changing one tab's context
  never touches another; switching tabs never changes any context. Unit-tested.
- `renderer/tabsStore.ts` — zustand store over the reducers. `documents.ts` — one Monaco model per tab (kept alive),
  per-tab view state (cursor/selection/scroll) saved/restored on switch, dirty = Monaco alternative version id vs the
  saved baseline (undo back to saved = clean), `revealEditorLine`, `executionTarget` (selection else whole document).
- `renderer/actions.ts` — every user action and its confirmations: close (unsaved prompt → cancel running query →
  `closeTabSession(tab,false)` → open-transaction prompt → force; Cmd+W presses queue so each closes one tab, presses
  during a prompt are ignored), open/save/save as (save as onto a file another tab has open turns that tab into
  untitled unsaved text), connection/database changes
  (`setTabContext`; `open_transaction` → confirm → force), `runTab` (no context → connection picker; connect on demand
  with password prompt; production confirmation; context re-checked after prompts). `execution.ts` is the only module
  importing query-execution.
- `renderer/TabStrip.tsx` — ARIA tablist (roving tabindex; Left/Right/Home/End move focus, Enter/Space activate,
  Delete closes, F2 renames). Each tab shows its environment as a 2px top rule and one slot at the end: the unsaved
  dot, replaced by × on hover (× always visible on a clean active tab).
- `renderer/api.ts` — `openQueryTab`: an empty query for a connection (explorer "New query") reuses a pristine active
  tab (untitled, empty, never connected) instead of opening a second one.
- `SQL_UNICODE_HIGHLIGHT` (monaco.ts): confusable/invisible characters are flagged in code only, never inside strings or
  comments (`N'Open – shipping'` is legitimate text).
- `renderer/tsqlLanguage.ts` — `tsql` Monarch grammar + language config (keywords from `@shared/sql/keywords`, data types,
  [..] / ".." identifiers, `N'..'` with `''`, `@var`, `@@fn`, `#temp`, nested `/* */`, `GO [n]` lines as
  `keyword.batch`). `monaco.ts` registers it and derives dark/light themes from tokens.css (rainbow brackets off).
- `renderer/formatting.ts` — sql-formatter `transactsql`, settings.formatting (keyword case, indent, tabs), each GO batch
  formatted separately; GO lines and comment-only batches kept verbatim. Selection or whole document, one undo step.
  A local worker runs the parser on demand and stays warm for 30 seconds. Editing, switching tabs or formatting
  again cancels pending work; only the original, unchanged model can receive the edit.
- `renderer/completion.ts` (pure, tested) + `completionProvider.ts` — keywords/functions/types always; databases,
  schemas, tables, views, procedures, functions, synonyms from `explorer:completionItems`; columns after `alias.`,
  `table.` or `schema.table.` when the alias resolves to exactly one FROM/JOIN/UPDATE/INTO/APPLY reference in the
  current statement (`explorer:columns`). `metadataCache.ts` fetches once per profile+database (prefetched when a tab's
  context is set/activated), remembers failures for 30 s, drops a profile's cache on disconnect. Never connects; no
  suggestions inside comments/strings. Qualifiers are matched backwards from the cursor within the existing
  context window. A late metadata response cannot refill an invalidated cache entry.
- `renderer/persistence.ts` — workspace.json `tabs` section: metadata always; SQL text only with
  `settings.restoreUnsavedText` (and only for untitled/dirty tabs, ≤ 2 M chars); turning the setting off rewrites the
  file without text immediately. Restore re-reads files (skipped if gone, unless their unsaved text was kept) and
  never connects.
- `renderer/sync.ts` — profile edits → tab chrome fields; deleted profile → tab loses its context; session `context`
  events (USE in a script) → `tab.database`; connect/disconnect → completion prefetch/invalidation.
- `main/` — `query-editor:openFile|readFile|saveFile|saveFileAs`. Native dialogs (.sql), UTF-8 (BOM stripped) or UTF-16
  by BOM, invalid UTF-8 rejected, 20 MB cap, atomic writes (tmp + fsync + rename, mode kept). **Path allowlist**: only
  paths the user picked in a dialog can be re-read or saved; persisted by main in `query-editor-files.json` (500 most
  recent). Logs carry sizes only, never paths or SQL.

## Keyboard (ADR 0005)
Menu accelerators: Cmd+N/O/S/Shift+S/W, Cmd+Shift+] / [ (next/previous tab), Cmd+Enter, F5 (hidden), Cmd+. (Stop),
Cmd+F, Cmd+Alt+F (Replace), Cmd+/, Cmd+Shift+F. Alt+Z (word wrap) and Cmd+Alt+= / - / 0 (editor font size via
settings.editorFontSize) are Monaco-only, never menu accelerators (ADR 0005); Cmd+= / Cmd+- are app zoom. Inside the editor Monaco owns Cmd+Enter, F5, Cmd+. (overrides
quick fix), Cmd+Shift+F, Alt+Z, Cmd+Alt+= / - / 0 (routed to `runCommand(...,'editor')`) plus its native Cmd+F,
Cmd+Alt+F, Cmd+/ (`--`); it calls preventDefault so the menu doesn't fire too. Cmd+B/N/O/S/W/, are left unhandled by
Monaco so the menu gets them — both proven in `tests/e2e/editor.spec.ts`. Tabs: double-click or F2 renames, middle
click closes, drag reorders, right-click for Rename / Duplicate / Save / Save as / Copy file path / Close / Close
others / Close to the right.

## Verify
`corepack pnpm vitest run --project unit src/features/query-editor` · `corepack pnpm test:e2e -- tests/e2e/editor.spec.ts`
(DB tests need `.env.test.local`). Screenshots `artifacts/verification/screenshots/m4-editor-*`, `m4-production-*`.
