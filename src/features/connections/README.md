# connections

Owns SQL Server connection profiles, saved credentials (safeStorage only), the connection lifecycle
(`ConnectionManager`, shared by every main-process feature) and the connection UI.

| Path | What |
|---|---|
| `contracts.ts` | `ConnectionProfile` (+ zod defaults/rules), `ConnectionProfileView` (never a password), `ConnectionStatus`, `ServerInfo`, channels `connections:*`, event `connections:status`, `profileAddress()` |
| `main/index.ts` | `registerConnectionsIpc(ctx)`, `getConnectionManager()`, public main exports |
| `main/manager.ts` | `ConnectionManager` (connect/disconnect/status, `openConnection`, `runMetadataQuery`, `onDisconnect`) |
| `main/service.ts` | profile CRUD coordinating profiles + credentials + live connections (IPC backing) |
| `main/profiles.ts` · `main/credentials.ts` · `main/safe-storage.ts` | `connections.json` · `credentials.json` (ciphertext only) · Electron safeStorage adapter |
| `main/tedious-config.ts` · `main/errors.ts` · `main/tds.ts` · `main/metadata-session.ts` | config mapping · error mapping · low-level tedious helpers · serial metadata connection |
| `renderer/` | `useConnectionsStore`, `ConnectionList`, `ConnectionDialog` (new/edit + password prompt + remove confirm), form model |

## Main-process API (for database-explorer, query-execution, ...)

`tds.ts` loads the patched tedious driver once, on the first connection or test rather than at app startup.
Request construction stays synchronous so cancellation checks and batch dispatch cannot be separated by a module load.

```ts
import { getConnectionManager } from '@features/connections/main';
const cm = getConnectionManager(); // available once registerConnectionsIpc ran (it runs before your registrar)

cm.getProfile(id): ConnectionProfile | undefined
cm.getStatus(id): ConnectionStatus            // { state: 'disconnected'|'connecting'|'connected'|'error', serverInfo?, error? }
cm.listStatuses(): ConnectionStatus[]          // non-disconnected only
cm.isConnected(id): boolean
cm.onStatusChange(cb): () => void              // main-side subscription (renderer gets `connections:status`)
cm.connect(id, { password?, remember? }): Promise<ConnectionStatus>   // throws IpcError (password_required, auth_failed, ...)
cm.disconnect(id): Promise<ConnectionStatus>
cm.onDisconnect(id, () => void | Promise<void>): () => void
cm.openConnection(id, { purpose: 'query' | 'metadata', database?, appName? }): Promise<tedious.Connection>
cm.runMetadataQuery<T>(id, sql, params?, { database?, timeoutMs? }): Promise<T[]>
```

**query-execution** — one dedicated connection per tab, never shared:
```ts
const conn = await cm.openConnection(profileId, { purpose: 'query', database, appName: 'SQL Studio' });
const off = cm.onDisconnect(profileId, () => session.dispose()); // mark tab disconnected, drop UI state
// ...execSqlBatch on conn...; on tab close: off(); await closeTediousConnection(conn);
```
`openConnection` throws `IpcError` `not_connected` unless the profile is connected (the user connects from the
explorer; never auto-connect, never reconnect production silently). The connection uses `requestTimeout =
profile.queryTimeoutMs` (0 = none), `useColumnNames:false`, `rowCollectionOnRequestCompletion:false`,
`rowCollectionOnDone:false`, `useUTC:true`. The manager also closes it on disconnect.

**database-explorer** — read-only catalog queries on the profile's serial metadata connection:
```ts
const rows = await cm.runMetadataQuery<{ name: string; schema: string }>(
  profileId,
  'SELECT s.name AS [schema], t.name FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id WHERE s.name = @schema',
  { schema: 'sales' },            // typed sp_executesql params: string→nvarchar, int→int, bool→bit, Date→datetime2, null
  { database: 'sqlstudio_test' }, // switched with USE [db] in the same queue slot (or use [db].sys.* names)
);
```
- FIFO queue, one request at a time on ONE connection per profile (tedious can't multiplex). Default timeout 30 s per query.
- Rows are plain objects keyed by column name (duplicate names: last wins — alias your columns).
- Errors are `IpcError`s with `AppError` (`permission_denied` for 229/230/262/297/300/916/15247, `sql_error`,
  `timeout`, `connection_lost`, `not_connected`), keeping SQL Server `number/state/severity/line`. The connection
  survives query errors and timeouts.
- Lost metadata connection: non-production profiles reopen lazily and retry the catalog query once (our own read-only
  SQL; never user SQL). Production profiles never reconnect silently: the query fails with `connection_lost` and the
  profile status becomes `error` until the user reconnects (reconnecting tears down and recreates everything).
- Database lists (`connections:databases`-style channels) belong to database-explorer.

### Lifecycle rules
- "Connected" = login validated + password held in memory for the session + metadata connection open. Remembered
  passwords are read from safeStorage when connecting; session-only passwords are forgotten on disconnect.
- `disconnect(id)` runs every `onDisconnect` listener, closes the metadata connection and every connection opened via
  `openConnection`, then clears the in-memory password. Connections are closed **without COMMIT**; SQL Server rolls
  back any open transaction (proven by `tests/integration/connections.test.ts`).
- Editing login-affecting fields (server, port, instance, auth, domain, username, default database, encrypt, trust)
  of a connected profile disconnects it. Deleting a profile disconnects it and deletes its saved password.
- App quit: `ctx.onShutdown` → `disconnectAll()`.
- Multiple profiles may be connected at once; each has independent connections.

## Config mapping (`buildTediousConfig`)
- `port` wins; `instanceName` is used only when `port` is empty (needs SQL Server Browser on UDP 1434 — the UI says
  so and recommends the TCP port); neither → 1433. `server` must be a bare host (no `\INSTANCE`/`,port`).
- Auth: `sql` → tedious `default`; `ntlm` → tedious `ntlm` with `domain` (required). NTLM is shown as "Windows (NTLM)
  credentials — experimental": it is NOT integrated Windows auth (Kerberos/SSPI) and is unverified (no NTLM test server).
- `encrypt` default true, `trustServerCertificate` opt-in, `connectTimeout`, `appName 'SQL Studio'`,
  `abortTransactionOnError:false`; SET options are tedious' SSMS-like defaults (ANSI_NULLS, QUOTED_IDENTIFIER, ARITHABORT ON...).

## Date/time values (`useUTC: true`) — note for query-execution / query-results
Verified with tedious 20.4.3 against SQL Server 2025 (`TZ=America/New_York`):
- `date`, `time`, `datetime`, `datetime2`, `smalldatetime` have no zone. With `useUTC:true` tedious builds a `Date`
  whose **UTC fields equal the stored wall-clock value**: format with `getUTC*()`/`toISOString()` (drop the `Z`).
  With `useUTC:false` values are built in the local zone: `2026-03-08T02:30` (US DST gap) silently became `03:30`,
  and `0001-01-01` picked up an LMT offset — so `false` corrupts data.
- `datetime2`/`time`/`datetimeoffset` carry sub-millisecond digits in `value.nanosecondsDelta` (fraction of a ms, e.g.
  `0.0004567` → the trailing `4567` of `.1234567`). Append them to show full 100 ns precision.
- `datetimeoffset` is returned as the UTC instant; **the original offset is discarded** by tedious' value parser. To
  display `-08:00`, read it from the raw value or have the query emit `CONVERT(nvarchar(34), col, 127)`.
- Date parameters are written using UTC fields (same rule in reverse).

## Errors (`mapConnectError`)
| Situation | `code` (kind `connection`) |
|---|---|
| 18456 login failed | `auth_failed` (number/state kept; message never echoes the password) |
| 4060 cannot open default database | `database_unavailable` |
| ETIMEOUT / ECONNREFUSED / ENOTFOUND / socket errors | `unreachable` with `host:port` |
| TLS certificate errors (self-signed, untrusted, hostname) | `certificate` + "Trust server certificate only for development servers you trust" |
| `EINSTLOOKUP`, or timeout with instance name and no port | `instance_lookup` + UDP 1434 / TCP port guidance |
| no password available | `password_required` (kind `validation`) — renderer opens the password prompt |
| secure storage unavailable when saving | `secure_storage_unavailable` (kind `validation`) — nothing is written |

## Credentials
- `credentials.json` holds only `{ [profileId]: { blob: base64(safeStorage ciphertext), updatedAt } }`.
- Electron 45: `isAsyncEncryptionAvailable` / `encryptStringAsync` / `decryptStringAsync` (sync APIs are deprecated);
  `shouldReEncrypt` re-saves. e2e runs with `--use-mock-keychain`.
- Unavailable encryption → refuse with "Secure storage is unavailable, so the password can't be saved. You can still
  connect by entering it each time." No plaintext fallback, ever.
- Undecryptable blobs (Keychain reset) are treated as "not saved" → the user is prompted.
- Duplicate copies the ciphertext as-is (same app key; plaintext never touched). Forget password deletes the blob
  and turns `rememberPassword` off; a live session keeps working until disconnect.
- A saved (or in-session) password is only ever sent to the target it was saved for, over TLS at least as strict:
  saving a profile whose server, port, instance, auth type, domain or username changed, or whose TLS got weaker
  (`encrypt` turned off, `trustServerCertificate` turned on), without re-entering the password deletes the saved one,
  and `test` refuses to reuse it then (`password_required`). Stricter TLS keeps it. This stops a compromised renderer
  from redirecting a stored password to another host, or downgrading TLS to read it on the wire, via `save`/`test`.
- Passwords are never logged, never in any IPC output, never in `connections.json`.

## Renderer API (`@features/connections/renderer`)
- `ConnectionList` — explorer rows (environment rail, name, address, status, context menu, double-click/Enter
  connects). Pass `renderChildren={(profileId) => <DatabaseTree … />}` to nest content under a connected, expanded
  profile without editing this feature. Mounted by `ExplorerPanel` (database-explorer).
- `useConnections()` → `[{ profile, status }]`, `useConnectionStatus(id)`, `useConnectionProfile(id)`,
  `useConnectionsStore` (actions: `connect`, `disconnect`, `openNewConnection`, `openEditConnection`, ...), `EnvDot`.
- `ConnectionDialog` — mounted once by `App.tsx`; renders new/edit, password prompt and remove confirmation.

## Verify
`corepack pnpm vitest run --project unit src/features/connections` ·
`corepack pnpm vitest run --project integration tests/integration/connections.test.ts` ·
`corepack pnpm test:e2e -- tests/e2e/connections.spec.ts` (screenshots `m2-*`).
