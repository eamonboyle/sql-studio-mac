# SQL correctness review (V1)

An independent reviewer proved each defect with a failing test against the real SQL Server before any fix. All are fixed, and the reproductions are now regression tests in `tests/integration/query-session-regressions.test.ts`, `tests/integration/query-execution-regressions.test.ts` and `src/features/exports/main/xlsx.test.ts`.

| # | Severity | Defect | Fix |
|---|---|---|---|
| D1 | High | Pressing Run while a database switch (`USE`) was in flight destroyed the session, losing the open transaction and temp tables; it was reported as "connection lost". | Run, database switch and close are queued per tab; a request clash is no longer treated as a lost connection. |
| D3 | Medium | A missing database in the pre-run `USE` produced two errors, one pointing at the user's SQL line. | Reported once ("Can't use database 'X': …") with no editor line. |
| D4a | Low–Med | Disconnecting during a query was reported as a failed query, not a cancelled one. | The cancel gets up to 2 s to finish before the connection closes; the query is reported as cancelled. |
| D4b | Medium | The disconnect message missed transactions opened by the running batch. | The message states what was rolled back ("any open transaction" when the count is unknown). |
| D5 | Medium | `sql_variant` values holding time, date, datetime2, smalldatetime or real were shown wrongly. | The tedious patch returns exact strings for these, and real as the shortest float32 number. |
| D6 | Low | Under `SET NOEXEC`, `FMTONLY` or `PARSEONLY` the transaction count went stale, so close and quit didn't warn. | The count is `null` when unknown, and unknown always warns. |
| D7 | Low | History didn't record rows affected. | Recorded. |
| D8 | Low | Rows affected left out DML with an `OUTPUT` clause. | Uses the statement type the server reports; counts everything except SELECT, like SSMS. |
| D9 | Low | Cancelling while still logging in waited for the login to finish. | Returns immediately; the SQL is never sent and the late connection is closed. |
| D10 | Low | XLSX export rounded decimals with more than 15 decimal places. | Written as exact text. |
| D11 | Low | XLSX export stripped control characters. | Preserved with OOXML `_xHHHH_` escaping; the read-back matches. |

Checked and correct: GO splitting edge cases, error line mapping with selections and batches, message ordering, cancel races, KILL/severity-21 session loss (the SQL is never re-run), no orphaned sessions, exact numeric/money/datetimeoffset values, duplicate and empty column names, large text and binary values, metadata for odd names and composite FKs, CSV quoting and formula rules, stale-export refusal, stale-event dropping.

A second review (architecture, performance, UX) found that message-heavy scripts froze the UI (30k PRINTs took 10.9 s; after message batching they take about 0.2 s), that keyboard focus got trapped in the editor (fixed with F6 pane cycling and Cmd+1/2/3), that tertiary text contrast was too low (now at least 4.5:1, enforced by a test), and that the inspector covered the tab strip (now a docked, resizable pane).
