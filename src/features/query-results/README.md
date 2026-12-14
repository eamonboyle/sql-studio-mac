# query-results

Owns the results area for the active query tab: result-set tabs, the virtualised grid (TanStack Table v9 +
TanStack Virtual), selection, copy, local sort, find, value inspection and the Messages panel. Renderer only —
no IPC channels (copy uses `navigator.clipboard`, allowed by `clipboard-sanitized-write` in `src/app/main/security.ts`).

| Path | What |
|---|---|
| `renderer/ResultsPanel.tsx` | Connected panel (Workspace): `useActiveTab()` + `useTabExecution(tabId)` → `ResultsView` |
| `renderer/ResultsView.tsx` | Header (result tabs, Messages + error badge, execution state + elapsed, sort hint, find bar, toolbar slot, Copy menu, maximise), empty states, truncation banner |
| `renderer/grid/ResultsGrid.tsx` | The grid: column model, row + column virtualisers, selection, keyboard, copy, sort, find, context menus |
| `renderer/grid/GridRow.tsx` | Memoised virtual row + cell rendering by type |
| `renderer/grid/ValueInspector.tsx` | Full value in read-only Monaco (JSON/XML pretty-printed), type, length, Copy |
| `renderer/MessagesPanel.tsx` | Virtualised SSMS-style messages, click error → `revealEditorLine`, Copy all, follow output |
| `renderer/resultsStore.ts` | zustand: per tab+execution view choice, per result-set column widths and sort; toolbar registry |
| `renderer/model/*` | Pure logic (unit-tested): `cells` (kinds, NULL, glyphs), `tsv`, `decimal`, `sort`, `selection`, `search`, `widths`, `format`, `messages`, `view` (labels, status, banner text) |

## Data flow
`TabExecution.resultSets[i].rows` is append-only and mutated in place by query-execution; each append creates a new
`ResultSetState` with `version + 1`. The grid reads `rows[i]` directly (no copies); memoised `GridRow`s get the row
array reference and primitive props, so an append re-renders only the scrollbar extent and newly visible rows.
The TanStack table instance models **columns only** (definitions keyed by ordinal `id: String(index)`, sizing,
resizing); rows never become TanStack `Row` objects (100k of them per append would defeat streaming).

## API for other features (`@features/query-results/renderer`)
```ts
// Toolbar slot (exports): rendered left of the Copy menu in the results header.
const off = registerResultsToolbarItem({ id: 'exports', order: 10, render: ({ tabId, execution, resultSet, running, copy }) => <ExportMenu … /> });
// ctx.copy(mode) copies from the visible grid exactly like the Copy menu (no-op on Messages).
buildTsv({ columns, rowAt, rows, cols, headers }) / buildTsvAsync(…, { onProgress, signal })  // Excel TSV
type ResultsGridApi = { copy(mode), selectAll(), focus(), findStep(±1), selectedCellCount() }  // header ↔ grid
type CopyMode = 'selection' | 'selectionWithHeaders' | 'rows' | 'rowsWithHeaders' | 'all' | 'allWithHeaders'
```
`resultSet` is null on the Messages view. `useResultsStore` exposes the per-tab view state if an exporter wants the
active result index.

## Decisions
- **NULL**: muted italic `NULL` in cells (the string `'NULL'` renders as normal text); **copied as `NULL`** like SSMS
  (so a paste is unambiguous). Bit shows and copies `1`/`0`; numbers/decimals/bigint copy exactly as delivered.
- **TSV**: tab-separated, `\n` between rows, no trailing newline; a field containing TAB, CR, LF or `"` is wrapped in
  quotes with `""` escaping (Excel rules). Copy with headers uses raw names (empty stays empty). Non-rectangular
  (Cmd+click) selections copy the rows × columns bounding set with unselected cells empty. The copy notice counts
  only selected cells, including overlaps once. Copies above 20,000 cells
  are built in yielding 50k-cell slices (100k × 9 copies in ~160 ms with frames ≤ 19 ms).
- **Line breaks / tabs in cells**: single-line cells show CR/LF/CRLF as a muted `↵` and TAB as a muted `⇥`; cells show
  at most 400 characters (`…`). The inspector and clipboard always carry the full raw value.
- **Header click selects the column**; sorting is the header's sort button (asc → desc → none) or the header context
  menu. Sort is **local to loaded rows** ("Sorted locally by X" in the results header with a clear button; never
  touches the database). It is an index permutation (`Uint32Array`) computed on request; while rows still stream it
  covers the rows loaded at request time and is recomputed once when the result set completes (the active cell stays on its row; the rest of the selection is dropped) — never per append.
  At 50,000 rows or more, a local worker pulls only the selected column in chunks and returns both stable index
  orders. The mounted grid caches the last such column (8 bytes per row for both directions). Changing columns,
  clearing the sort or leaving the grid cancels pending work. Copy and Find use the currently displayed order.
  NULLs first ascending / last descending (SQL Server). Numeric columns and all-numeric text columns compare as
  numbers. Fixed-scale decimal strings use three exact signed groups of up to 13 digits, computed once per row.
  Mixed scales and numeric text use exact string comparisons when doubles tie. Text uses a case-insensitive
  collator. datetimeoffset sorts by UTC instant, with fractional ticks kept separately for 100 ns precision.
  Row numbers stay with their rows (they show the original position). Copy follows the sorted view; exports keep the server's order.
- **Find** (Cmd+F with grid focus — Monaco owns Cmd+F in the editor; or the search button): case-insensitive substring
  on loaded values, NULL cells never match, highlights all matches, Enter/Shift+Enter step, "n of m". It filters
  nothing. Pasting or growing the query by multiple characters starts a search on the next event loop turn.
  Ordinary typing waits for a 100 ms pause. While streaming it scans only new rows in 5,000-row steps and
  the remainder on completion. New matches
  don't move the current match, selection or scroll. Changing the query or display order starts a fresh search.
- **Widths**: from the header and the first 200 values (+1 char slack), type-based when nothing non-NULL was sampled,
  clamped to 48–480 px; users can drag to 2,000 px; double-click the edge autosizes from 200 rows at the scroll position.
- **Column notes**: `ColumnInfo.precisionWarning` / `note` render a header icon with a tooltip. Exact values mean the
  driver no longer sets them; they only appear if the tedious patch is missing (see query-execution).
- **Messages**: SQL errors via `formatSqlMessage` (Msg/Level/State/Line) in the error colour; PRINT/info as text;
  row counts and system lines secondary; non-SQL failures labelled "Connection error" / "SQL Studio error". A
  completion line is added only if query-execution did not emit one. Auto-follows output unless scrolled up.
  Virtualised (TanStack Virtual, measured rows) and rebuilt only when `messagesVersion` changes; Cmd+A then Cmd+C
  and the Copy button copy every line, not only the rendered ones; error lines still click through to the editor.
- **Per-tab UI state** (view, widths, sort) is dropped when the query tab closes (`forgetTab`).
- **Truncation banner**: when fewer rows are stored than received. Stored < the execution's preview limit means a
  memory budget in main stopped storage: the banner says so (see Messages) instead of offering the preview-limit setting.
- **Auto view**: first result set as soon as one exists; Messages when the execution ended (or failed) without any.
  A user's tab choice sticks until the next execution.

## Keyboard (grid focused)
Arrows / Shift+arrows, Home/End (row start/end), Cmd+arrows (edges), PageUp/PageDown, Cmd+A, Cmd+C (Shift: with
headers), Cmd+F, Enter/Space (inspect), Esc (collapse to active cell). Mouse: click, Shift+click, drag (auto-scrolls),
Cmd+click (add), row numbers select rows, header selects columns, corner selects all, double-click inspects.

## Verify
- `corepack pnpm vitest run --project unit src/features/query-results` — model + jsdom component tests.
- `corepack pnpm test:e2e -- tests/e2e/results.spec.ts` — real server: types/NULL/Unicode, selection + clipboard,
  resize/autosize, sort, find, inspector, multi/zero-row/duplicate sets, running state, errors + line reveal,
  preview-limit banner, 100k/wide perf (writes `artifacts/verification/results-perf.json`). Screenshots
  `artifacts/verification/screenshots/m5-*-{dark,light}-{1280x800,1440x900,1920x1080}.png`.

## Limitations
- Value inspector colours XML (Monaco's Monarch grammar) and JSON (small local tokenizer, no language-service worker);
  anything else is plain text.
- Very large previews: rows are 22–26 px, so beyond ~1.3M loaded rows the scroll height exceeds Chromium's maximum
  element height (preview limits above 1M are allowed by settings but not scaled yet).
- Selection resets when the tab's result set remounts (switching editor tabs); widths and sort persist per execution.
