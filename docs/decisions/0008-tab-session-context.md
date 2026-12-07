# 0008 — Query tab session context (connection / database changes)

Status: accepted (M4)

**Context.** Each query tab owns one SQL Server session (ADR 0001) whose state — temp tables, `SET` options, the
current database and open transactions — persists across executions. The toolbar lets the user change the tab's
connection or database, and a query can run `USE`. The brief requires clear semantics, no silent switches, and never
implying that state survived when it didn't.

**Decision.** `query:setContext { tabId, profileId, database?, force? }` (renderer `setTabContext`):
- **No session yet** → the context is only recorded; the session opens lazily on the first run, in that database.
- **Same profile, other database** → `USE [db]` on the *existing* session. Temp tables, `SET` options and open
  transactions survive (as in SSMS). Allowed with an open transaction; the returned `transactionCount` reports it.
  A failing `USE` (no such database / no access) throws `sql_error` ("Can't use database 'db': …") and the session
  keeps its database. `setContext`, `execute` and `closeSession` of one tab are queued in call order, so a Run
  pressed while the `USE` is in flight runs after it (never two requests on one connection).
- **Other profile** → a session can't move between servers/logins, so it is **closed**. If `@@TRANCOUNT > 0` the call
  is refused with `IpcError` code `open_transaction` unless `force: true`. Closing never commits: SQL Server rolls the
  transaction back on disconnect, and the tab's messages say "… N open transactions were rolled back by the server
  (not committed)." The new profile's session opens lazily on the next run.
- `query:execute` follows the same rules: a different `database` than the session's runs `USE` first and emits
  "Changed database context to 'db'."; a different profile closes the session (refused with an open transaction).
- `USE` inside user SQL updates the session's database (tedious `databaseChange` + `DB_NAME()` after every execution)
  and is reported through a `context` event; the editor binds its database picker to that value.
- Session loss (socket drop, KILL, severity ≥ 20) and profile disconnect emit `context { connected: false }` and an
  explicit message that temp tables, SET options and transactions are gone. The next run opens a new session and says
  so; nothing is re-run automatically.
- Closing a tab: `query:closeSession { force:false }` returns `{ closed:false, openTransactionCount }` while a
  transaction is open (the editor warns); a running query is cancelled first.
- `transactionCount` is `null` when unknown (the post-execution probe returned no row, e.g. under `SET NOEXEC ON`);
  every check above treats unknown like an open transaction.

**Consequences.** The database shown in the toolbar is always where the next statement runs; switching servers is
explicit and can't silently discard (or commit) work.
