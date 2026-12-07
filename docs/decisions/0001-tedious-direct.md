# 0001 — Use tedious directly (no node-mssql pool)

Status: accepted (M1)

**Context.** Query tabs need persistent session state (temp tables, `SET` options, open transactions,
`USE db`). A pooled client (node-mssql) hands out arbitrary connections per request, so session state
is not preserved and cancellation targets are ambiguous.

**Decision.** Use `tedious` 20.x directly in the main process. Each query tab owns one dedicated
`Connection` (QuerySession); metadata uses a separate serial connection per profile. No connection is
shared between tabs, and user SQL is never automatically retried.

**Consequences.** We own connection lifecycle, batching (GO splitting), cancellation
(`connection.cancel()`), type conversion to `CellValue`, and cleanup on tab close/app quit
(`ctx.onShutdown`). No native ODBC drivers are required.
