# query-execution

Owns per-tab SQL sessions, GO batch splitting, execution, cancellation, messages and streamed results.

| Path | What |
|---|---|
| `contracts.ts` | `ColumnInfo` (+ `formatColumnType`), `CellValue`, `QueryMessage`, `ExecutionEvent`, `QuerySessionInfo`, channels `query:execute|cancel|closeSession|setContext|ack`, event `query:event` |
| `main/service.ts` | `QueryExecutionService` — tab → `QuerySession`, execute/cancel/ack/closeSession/setContext, latest results per tab, disconnect handling. Electron-free (tests drive it with a fake `EventSink`) |
| `main/session.ts` | `QuerySession` (dedicated tedious connection, spid/database/@@TRANCOUNT, loss detection) and `Execution` (batches, messages, status lifecycle, cancel, timeout) |
| `main/stream.ts` | `ResultStream` — row conversion, preview limit, memory budget, batching (≤50 ms / 1000 rows / 2 MB), ack backpressure |
| `main/convert.ts` | tedious metadata → `ColumnInfo`, `convertValue`/`createConverter` (see "Values") |
| `main/messages.ts` | INFO/ERROR tokens and DONE counts → `QueryMessage` (SSMS wording) |
| `main/index.ts` | `registerQueryExecutionIpc(ctx)`, `getExecutionResults(tabId, executionId)` |
| `renderer/` | `useExecutionStore`, `useTabExecution`, `useTabSession`, `executeTab`, `cancelTab`, `closeTabSession`, `setTabContext`, `subscribeQueryEvents` (contract: `renderer/types.ts`) |

## Renderer API (`@features/query-execution/renderer`)
```ts
await executeTab({ tabId, profileId, database, sql, selection: { startLine, startColumn } }); // preview limit from settings
await cancelTab(tabId);                         // targets the tab's current executionId
await setTabContext(tabId, profileId, db);      // throws IpcClientError 'open_transaction' (profile switch) → confirm → force=true
const { closed, openTransactionCount } = await closeTabSession(tabId, false); // warn when !closed
const exec = useTabExecution(tabId);            // status, resultSets[{columns, rows, received, truncated, done, version}], messages
const session = useTabSession(tabId);           // live { profileId, database (follows USE), transactionCount, connected }
```
- The editor must confirm production runs **before** `executeTab`, and should bind its database picker to
  `useTabSession(tabId).database` (it follows `USE`). A running tab ignores a second `executeTab`.
- Events of a previous/cancelled execution are dropped by `executionId`; events that arrive before `execute`
  returns are buffered and replayed. Rows are appended in place (`rows.length` = stored, `version` bumps).
- A rejected execute (not connected, busy, open transaction) becomes a `failed` execution with the error as a message.

## Execution semantics
- **Session per tab**: opened lazily via `ConnectionManager.openConnection(profileId, { purpose: 'query' })`
  (`program_name` "SQL Studio - Query"), retained across executions: temp tables, SET options, `USE` and open
  transactions persist. Never shared between tabs. Different tabs run concurrently.
- **Batches**: `splitBatches` (ADR 0007); a GO error fails the execution before anything is sent. Each batch runs with
  `execSqlBatch` (not `sp_executesql`) on the same session; `GO n` repeats. **Errors**: SQL errors are reported as
  messages and execution **continues with the next batch** (SSMS). It stops on cancel, timeout, connection loss or a
  severity ≥ 20 error. Any error → status `failed` ("Completed with N errors") with every message kept.
- **Per-tab ordering**: `execute`, `setContext` and `closeSession` of a tab are queued in call order, so a Run pressed
  while a database switch (`USE`) is still in flight waits for it instead of overlapping it on the connection.
- **Statuses**: `connecting` (only when opening a session) → `executing` → `receiving` (first row) → `completed` |
  `failed` | `cancelled`; `cancelling` after a cancel request. One `done` event per execution.
- **After every execution** (session healthy) `SELECT @@SPID, DB_NAME(), @@TRANCOUNT` runs on the same session and a
  `context` event reports database + transaction count. `USE` is also tracked live (`databaseChange`). If the probe
  returns no row (the session is under `SET NOEXEC`/`FMTONLY`/`PARSEONLY`) the count is **unknown** (`null`), which
  close-tab, change-connection and quit treat like an open transaction (warn / `open_transaction`).
- **Execute with another database** than the session's: `USE [db]` first, with the message "Changed database
  context to 'db'." — never silent. If that `USE` fails it is reported once as "Can't use database 'db': <server
  message>" (no editor line) and nothing is run. Another profile: like `setContext` (refused with `open_transaction`).
- **Cancel**: only the tab's current `executionId`; sends an attention and waits for tedious to confirm it before the
  session can run again. Message: "Query cancelled. Statements that completed before cancellation are not rolled back
  automatically; any open transaction remains open (@@TRANCOUNT = n)." (n re-read after the cancel). A cancel while
  the session is still logging in (`connecting`) finishes at once without sending the SQL; the connection that arrives
  later is closed.
- **Timeout**: profile `queryTimeoutMs` per batch (0 = none) → `timeout` error, remaining batches skipped.
- **Session loss** (socket closed, KILL, severity ≥ 20): message "Connection lost. The session's temporary tables, SET
  options and open transactions are gone (the server rolls back uncommitted work)." + `context { connected:false }`.
  The failed SQL is **never** re-run; the next user-initiated execution opens a new session (if the profile is still
  connected) and says so.
- **Disconnect** (`ConnectionManager.onDisconnect`): running queries are cancelled (status `cancelled`; the cancel gets
  up to 2 s to complete so @@TRANCOUNT is re-read), sessions closed (never commit) and each affected tab gets
  "Disconnected from X. … N open transactions were rolled back by the server (not committed)." — or "The server rolled
  back any open transaction" when the count is unknown.
- **Window reload/close** (Cmd+R in dev): the window's running executions are cancelled (nothing can show, ack or
  cancel them any more, and the tab would stay busy); sessions stay open, so temp tables and transactions survive.
- **Context changes**: see ADR 0008 (`setContext`). **Close**: `closeSession(tabId, false)` refuses while
  @@TRANCOUNT > 0; a running query is cancelled first. Results memory is released on close and on the next run.

## Messages
PRINT → `print`; INFO tokens → `info` (5701/5703 context-change noise hidden like SSMS); ERROR → `error` with
`number/severity/state/line/procName` and `editorLine = mapErrorLine(batch.startLine, line, selection.startLine)` (not
for lines inside procedures). Every DONE with a count → `rowcount` "(N rows affected)" (SELECTs too, like SSMS; not
with NOCOUNT; not the SELECT-type counts without a result set that `SET @x = …` / `SELECT @x = …` send, which SqlClient
and SSMS skip too). `system`: completion time + duration, cancellation, loss, precision notes, "Commands completed
successfully." when nothing else was produced. `done.rowsAffected` sums the counts of every statement except SELECT —
INSERT/UPDATE/DELETE/MERGE (also with `OUTPUT`) and SELECT INTO — like SqlClient's `RecordsAffected` (SSMS); it uses the
DONE token's `curCmd`, which the patched driver passes to done events (ADR 0009). It is also passed to history. `done.error.kind`
distinguishes `sql` / `connection` / `validation` / `internal`. No JS stack traces.

**Delivery and limits.** Messages are batched into `messages` events (≤50 ms / 500 messages, flushed before any other
event so server order is kept, e.g. a PRINT before the result set it precedes); the renderer appends them in place and
bumps `TabExecution.messagesVersion` (memoise on it). Per execution at most `MESSAGE_LIMIT` (10,000) PRINT / info /
row-count messages are kept; when the limit is hit a system line says so, and at the end "N more messages were not
shown (message limit)." Errors and system lines are never capped. 30k PRINTs: ~0.1 s in main, ~60 events.

## Values (`CellValue`, verified with patched tedious 20.4.3 + SQL Server 2025)
Query connections set `exactValues: true`, an option added by our tedious patch (`patches/tedious@20.4.3.patch`,
ADR 0009; metadata connections keep tedious defaults).
| Type | Value |
|---|---|
| int, smallint, tinyint, float | number · real → shortest float32 number (`3.4E+38` not `3.3999999521443642e38`) |
| bigint | string (tedious returns a string) |
| decimal, numeric, money, smallmoney | **exact** string with `scale` fraction digits (money/smallmoney 4): `12345678901234567890.1234567890`, `1.5000`, `922337203685477.5807` — decoded by the patched driver |
| bit | boolean |
| date / time(n) / datetime / smalldatetime / datetime2(n) | `YYYY-MM-DD`, `HH:MM:SS.fffffff` (scale digits), `… .fff`, `… HH:MM:SS`, `… .fffffff` — UTC getters (useUTC) + `nanosecondsDelta` |
| datetimeoffset(n) | `YYYY-MM-DD HH:MM:SS.f{n} ±hh:mm` in the stored offset, e.g. `2024-02-29 23:59:59.1234567 -08:00` (patched driver) |
| uniqueidentifier | upper-case string |
| binary, varbinary, image, timestamp/rowversion, CLR UDTs (geography, hierarchyid) | `0x` + upper-case hex; capped at 2 MiB with "… (truncated, N bytes)" |
| char/varchar/nchar/nvarchar/text/ntext/xml | string (capped at 4 Mi chars with "… (truncated, N characters)") |
| sql_variant | by runtime type, formatted like that type: decimal/money/datetimeoffset exact; date/time/datetime2/smalldatetime as above (decoded as text by the patched driver); real → shortest float32 number (`0.1`) |

`ColumnInfo.sqlType` is the lower-case base name (`length` -1 = max). `precisionWarning`/`note` are no longer set
(exact values); the double/Date fallbacks in `convert.ts` (approximate text + a system message, `+00:00`) only run
if the driver patch is missing — `main/tedious-patch.test.ts` fails in that case and on any tedious version change.

## Large results
- Rows are sent in `rows` events of ≤1000 rows / ≤2 MB, at least every 50 ms (never one event per row). Each row
  batch carries `seq`; the renderer acks it (`query:ack`) and main **pauses the tedious request** at 4 unacked
  batches, resuming at ≤2 (a 30 s watchdog resumes if the renderer stops acking).
- Preview limit (settings `previewRowLimit`, default 10,000) per result set: rows beyond it are drained and counted,
  not stored; progress-only `rows` events (empty `rows`, growing `received`) keep the UI moving; `resultSetDone`
  says `truncated: true`. Two memory budgets also stop storage (rows keep being counted; the result is marked
  truncated and a system message names the limit): 256 MB per execution, and 1 GB for the stored rows of every tab's
  latest execution together (`SharedMemoryBudget`, released when a tab's results are replaced or its session closes).
- Main keeps the stored rows of each tab's **latest** execution for exports: `getExecutionResults(tabId,
  executionId)` → `[{ columns, rows, received, truncated, done }]` (undefined if not the latest).
- Measured (M-series Mac, Docker SQL Server 2025, `SELECT * FROM dbo.BigTable`, 100k × 9): ~210 ms end to end in
  main, 100 `rows` events, ~47 MB heap for 100k stored rows; preview 1000 → 1000 stored / 100,000 received.

## Safety
Never auto-retry user SQL; never re-run after a lost connection; never silently switch database or connection; never
describe cancellation or disconnect as commit. Logs carry only tabId, executionId, counts, durations and codes.

## Verify
`corepack pnpm vitest run --project unit src/features/query-execution` ·
`corepack pnpm vitest run --project integration tests/integration/query-execution.test.ts` (writes only temp tables
and `dbo.__exec_test` in sqlstudio_test; KILLs only its own session).
