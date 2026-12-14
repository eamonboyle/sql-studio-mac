# query-history

Opt-in query history: a searchable list of the SQL you ran, kept only on this Mac.

## Privacy rules
- **Off by default.** A query is recorded only when BOTH `settings.historyEnabled` and the profile's `historyEnabled`
  (default on) are true. Both are read in main at record time, so toggles apply to the next query.
- Turning history off stops recording; existing entries stay until the user deletes them or uses Clear.
- Stores SQL text + metadata only: `{id, sql, profileId, profileName (snapshot), database, executedAt, durationMs,
  status: completed|failed|cancelled}`. Never result rows, never passwords. SQL is never logged.
- Statements over 1 MB are **skipped** (not truncated); a counter (`skippedTooLarge`) is logged without their text.
- Bounded to `settings.historyLimit` (default 1000); the oldest entries are trimmed when recording.
- `history.json` (userData) is versioned + atomic (`@app/main/storage`); writes are debounced to at most one per second
  and flushed on quit. This file is the only place SQL text is stored besides workspace persistence.

## Contracts (`contracts.ts`)
`history:list {query?, profileId?, database?, status?, limit<=500, offset}` -> `{entries (newest first), total, facets}`
(`facets` = distinct connections/databases across all entries, for the filter menus) · `history:delete {id}` ·
`history:clear` · event `history:changed {total}`.

## Main
- `main/store.ts` `HistoryStore`: Electron-free (tests use a memory storage). Paging reverses only the requested
  slice. Filter choices and the last filtered list are reused until history changes. A flush waits for an
  in-progress save; after a failed save the next flush writes the pending changes again.
- `main/index.ts` subscribes to `onExecutionFinished` from query-execution (`QueryExecutionService.onFinished`).

## Renderer (`@features/query-history/renderer`)
- `clearQueryHistory()` — used by Settings (confirm first).
- `<SidebarViews explorer={...}/>` — Explorer | History switch in the sidebar; registers `view.toggleHistory`
  (View > Show Query History, Cmd+Y).
- History view: debounced case-insensitive substring search, connection/database/status filters, virtualised list
  (TanStack Virtual, pages of 200), preview of the full SQL, Open in new tab (double-click / Enter; **never executes**),
  Copy SQL, Delete (Delete key), Clear all (confirmed). When history is off the panel explains it and offers Open settings.
  Row titles read only through the first code line, including scripts with CR, LF or CRLF line endings.

## Verify
`pnpm test` (store, formatting) · `pnpm test:integration` (`tests/integration/history.test.ts`, real server) ·
`pnpm test:e2e tests/e2e/history.spec.ts` (screenshots `m6-history*`).
