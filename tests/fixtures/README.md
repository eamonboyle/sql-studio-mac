# SQL Studio test fixture (`sqlstudio_test`)

Synthetic, idempotent SQL Server fixture for integration/e2e tests. Running it drops and recreates every fixture object in the target database.

## Run

```sh
tsx scripts/db/setup.ts      # creates + marks the DB if missing; refuses an existing DB without sqlstudio_fixture; runs sqlstudio_test.sql
tsx scripts/db/teardown.ts   # drops the sqlstudio_test* database
```

Config comes from `.env.test.local` (`SQLSTUDIO_TEST_SERVER|PORT|USER|PASSWORD|DATABASE|TRUST_CERT`).
Or with sqlcmd: `sqlcmd -S localhost -U sa -C -I -d sqlstudio_test -b -i tests/fixtures/sqlstudio_test.sql`
(use `-I`, otherwise sqlcmd sets QUOTED_IDENTIFIER OFF for your later ad-hoc queries on filtered indexes/computed columns).

## Safety rules

- Only a database named `sqlstudio_test` or `sqlstudio_test_[a-z0-9_]+` is ever touched. Scripts validate `SQLSTUDIO_TEST_DATABASE`, refuse non-localhost servers unless `SQLSTUDIO_TEST_ALLOW_REMOTE=1`.
- The fixture's first batch `THROW`s if `DB_NAME()` doesn't match, and a second batch sets `SET NOEXEC ON` so nothing runs even if the client ignores errors.
- The database carries extended property `sqlstudio_fixture = 'true'`. Tests must call `assertTestDatabase(conn)` from `scripts/db/guard.ts` (checks name pattern + property) before destructive operations. Teardown does too.
- Server-level objects: login `sqlstudio_limited`, and optionally `sqlstudio_screens` (below).

## Screenshot login (optional)

When `SQLSTUDIO_SCREENS_PASSWORD` is set in `.env.test.local`, `db:setup` creates login `sqlstudio_screens` with
`DENY VIEW ANY DATABASE` and makes it the owner of the test database. Connected as this login, SQL Studio lists only
`master`, `tempdb` and the test database, so screenshots taken on a shared server never show other databases.

## Limited login (permission-failure tests)

`sqlstudio_limited` / default password `SqlStudio_Limited_T3st!` (test-only; `CHECK_POLICY=OFF`). Setup overrides it with `SQLSTUDIO_TEST_LIMITED_PASSWORD` if set. Permissions: `SELECT` on schema `sales`; `DENY SELECT` on schema `hr`; `DENY VIEW DEFINITION` on `dbo.usp_WithParams`. No access to `dbo` tables.

## Inventory

Schemas: `dbo`, `sales`, `hr`, `[weird schema]`, `audit`.

| Object | Rows | Notes |
|---|---|---|
| sales.Customers | 5 | identity, unique, check, defaults, non-persisted computed `FullName`, filtered + included indexes, trigger `trg_Customers_Audit` (writes audit.ChangeLog) |
| sales.Orders | 5 | FK, filtered index (`Status='Open'`), datetimeoffset |
| sales.OrderLines | 6 | composite PK (OrderId, LineNumber), persisted computed `LineTotal` |
| sales.OrderLineNotes | 2 | multi-column FK to OrderLines |
| hr.Employees | 4 | self-referencing FK, persisted computed `FullName`, money |
| dbo.Products | 4 | rowversion, nonclustered PK + clustered index |
| audit.ChangeLog | 0 | bigint identity; trigger target |
| dbo.TypeSamples | 7 | every type in the spec (see below) |
| dbo.BigTable | 100,000 | ids 1..100000, 9 cols |
| dbo.WideTable | 1,000 | 61 columns (RowId + 60) |
| dbo.[Order Details], dbo.[weird]]name], [weird schema].[select], dbo.[dotted.table.name], dbo.[Ünïcødé Tåble] | 2/2/2/2/3 | unusual names |
| Views | | dbo.vw_CustomerOrders (5 rows), sales.vw_Summary (5 rows) |
| Synonym | | dbo.syn_Customers -> sales.Customers |
| Functions | | dbo.fn_OrderTotal (scalar), dbo.fn_CustomerOrders (inline TVF), dbo.fn_TopProducts (multi-statement TVF) |

TypeSamples rows: 1 typical/large (100,000-char varchar(max), 10,000-byte varbinary(max), emoji/CJK/Arabic, `decimal(38,10)` = `12345678901234567890.1234567890`, int/bigint max, datetime2(7) 100ns digits, datetimeoffset -08:00, xml, JSON, sql_variant); 2 minimums; 3 all NULLs; 4 tabs/newlines/quotes/delimiters; 5-6 formula-injection prefixes `= + - @` (and tab); 7 max dates / tiny decimals.

### Procedures

| Proc | Purpose |
|---|---|
| dbo.usp_WithParams `@CustomerId, @Country='US', @Limit=10, @Total OUTPUT, @Label OUTPUT='default'` | params/defaults/output, return value 7, one result set |
| dbo.usp_MultiResult | 3 result sets, 2nd has zero rows but has columns |
| dbo.usp_Messages | PRINT + RAISERROR severity 0 and 10 WITH NOWAIT (~200ms apart), then one result set |
| dbo.usp_ErrorAfterResult | returns a result set, then RAISERROR severity 16 |
| dbo.usp_Slow `@seconds int = 10` | WAITFOR DELAY, for cancellation/timeout tests |
| dbo.usp_DuplicateColumns | `SELECT 1 AS id, 2 AS id, 'x' AS [name], 'y' AS [name]` |
| dbo.usp_Encrypted | WITH ENCRYPTION (definition unavailable) |

Expected object counts (`sys.objects`, non-shipped): 15 user tables, 2 views, 7 procs, 3 functions, 1 trigger, 1 synonym.
