# Architecture

SQL Studio is a single-window Electron app. All privileged work (SQL Server connections, files,
credentials) happens in the **main** process; the **renderer** is a sandboxed React UI that can only
call explicitly declared IPC contracts.

```
┌──────────── renderer (sandboxed, contextIsolation, no Node) ────────────┐
│ React shell (src/app/renderer) + feature UIs (src/features/*/renderer)   │
│ zustand store per feature · Monaco (bundled locally) · ipc client        │
└───────────────▲──────────────────────────────────────┬───────────────────┘
                │ events (ipc.on)                      │ ipc.invoke(contract, input)
┌───────────────┴─── preload: window.sqlStudio {invoke,on,platform} ───────┐
│ frozen channel allowlist (src/shared/ipc/channels.ts); no zod/node       │
└───────────────▲──────────────────────────────────────┬───────────────────┘
                │ ctx.emit                              │ ctx.handle: sender check → zod → handler → {ok,value}|{ok:false,error}
┌───────────────┴──────────── main (Node) ─────────────▼───────────────────┐
│ src/app/main: window, security, menu, logger, storage, ipc registration │
│ src/features/*/main: tedious sessions, safeStorage, file dialogs, export │
└──────────────────────────────────────────────────────────────────────────┘
```

## Process model
- **main** (`src/app/main/index.ts`): `configureEnvironment()` → logger → `applySecurityPolicy()` →
  settings → IPC router → `registerAllIpc()` (one `register<Feature>Ipc(ctx)` per feature, listed in
  `src/app/main/ipc.ts`) → native menu → window.
- **MainContext** (`src/app/main/context.ts`) is the only thing features receive: `handle`, `emit`,
  `log`, `storage`, `paths`, `env`, `getMainWindow()`, `onShutdown(task)`.
- **preload** (`src/app/preload/index.ts`) is bundled to a single CJS file (`out/preload/index.cjs`) so
  it runs in the sandbox; it imports nothing but `electron` and the channel list.
- **renderer** entry `src/app/renderer/main.tsx` → `App.tsx` (bootstrap stores, commands, theme).

## IPC
- `src/shared/ipc/contract.ts`: `defineInvoke(channel, zodSchema, output<T>())`, `defineEvent(channel, payload<T>())`.
  Channel names are typed against `src/shared/ipc/channels.ts`, so an unlisted channel is a type error;
  `channels.test.ts` fails if the list and the contracts drift.
- `src/shared/ipc/main/router.ts`: `handle()` rejects senders that are not our window's top frame at our
  origin (`forbidden`), validates input (`invalid_input`), maps `IpcError` to `AppError`, and hides all other
  errors behind a generic `internal` error. Responses are `{ok:true,value}|{ok:false,error}` envelopes, so
  errors cross IPC as data (Electron would otherwise leak `Error invoking remote method` strings).
- `src/shared/ipc/renderer/client.ts`: `ipc.invoke(contract, input)` → typed output or throws
  `IpcClientError` (`code`, `kind`, `error: AppError`). `ipc.on(event, cb)` → unsubscribe.
- Events are main→renderer only and are not re-validated (trusted source).

## Security (brief §16)
| Control | Where |
|---|---|
| `contextIsolation`, `sandbox`, `nodeIntegration:false`, `webSecurity`, no webview, `app.enableSandbox()` | `window.ts`, `security.ts` |
| CSP meta (build-time, `csp.ts`) + CSP response header in production | `electron.vite.config.ts`, `security.ts` |
| Navigation blocked (`will-navigate`, `will-redirect`), `window.open` denied, webviews blocked | `security.ts` |
| Permission requests denied (except sanitized clipboard write) | `security.ts` |
| External URLs: https only, via `shell.openExternal`, never in e2e | `security.ts` |
| IPC sender + input validation, no stack traces to renderer | `shared/ipc/main/router.ts`, `sender.ts` |
| Sanitised logs (redact secrets, omit SQL/rows, errors reduced to name/code/number) | `logger.ts` |
| Atomic, versioned JSON persistence, 0600 files | `storage.ts` |
| Electron fuses (no RunAsNode/NODE_OPTIONS/--inspect, asar integrity) in packaged builds | `electron-builder.yml` |
| Test-only env switches ignored in packaged builds | `paths.ts` |

CSP: `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:;
font-src 'self' data:; worker-src 'self' blob:; connect-src 'self'; object-src/frame-src/base-uri/form-action 'none'`.
`style-src 'unsafe-inline'` is required because Monaco injects `<style>` elements and inline styles.
Dev adds `'unsafe-inline'` scripts (React Refresh preamble) and `ws://localhost:*` (HMR) only.

## Feature map
```mermaid
flowchart LR
  subgraph Renderer["Renderer (sandboxed React)"]
    UI["Shell + feature UIs<br/>zustand store per feature"]
    Monaco["Monaco editor"]
  end
  Preload["Preload: frozen channel allowlist"]
  subgraph Main["Main (Node)"]
    Router["IPC router<br/>sender check, zod, envelopes"]
    Conn["connections<br/>profiles, safeStorage, ConnectionManager"]
    Exp["database-explorer + schema-inspector<br/>metadata connection (serial)"]
    Exec["query-execution<br/>QuerySession per tab, ResultStream"]
    Exports["exports<br/>CSV / XLSX writers"]
    Store["workspace, settings, history,<br/>query-editor files<br/>JSON in userData"]
  end
  SQL[("SQL Server")]
  UI --> Preload --> Router
  Router --> Conn & Exp & Exec & Exports & Store
  Router -. events .-> Preload -.-> UI
  Conn --> SQL
  Exp --> SQL
  Exec --> SQL
  Exec -- latest results --> Exports
```

| Feature | Main (privileged) | Renderer |
|---|---|---|
| connections | profiles, credentials, tedious connection lifecycle | connection dialog, explorer roots |
| database-explorer, schema-inspector | metadata queries on the profile's metadata connection | lazy tree, search, inspector |
| query-editor | SQL file dialogs + path allowlist | Monaco, tabs, toolbar, formatting, autocomplete |
| query-execution | `QuerySession` per tab, batches, streaming, cancel | execution store, event subscription |
| query-results | none | virtualised grid, messages panel, copy |
| exports | CSV/XLSX writers, save dialog | export menu, progress toasts |
| query-history, settings, workspace | JSON stores | dialogs, stores |

## Sessions
- Each query tab owns **one dedicated tedious connection** (`QuerySession`), opened lazily and kept between runs, so
  temp tables, `SET` options, `USE` and open transactions persist. Sessions are never shared between tabs.
- Metadata (explorer, inspector, autocomplete) uses its own serial connection per profile, never a query session.
- `execute`, `setContext` and `closeSession` of one tab are queued in call order. User SQL is never retried; a lost
  connection is reported and the next user-initiated run opens a new session (ADR 0008).

## Streaming and backpressure
Rows leave main in `rows` events of at most 1000 rows / 2 MB, flushed at least every 50 ms. The renderer acknowledges
each batch (`query:ack`); main pauses the tedious request at 4 unacknowledged batches and resumes at 2 (a 30 s
watchdog resumes if acks stop). Rows beyond the preview limit (`previewRowLimit`, default 10,000 per result set) are
drained and counted, not stored; the result is marked truncated.

**Messages** (PRINT, info, row counts) are batched into `messages` events (at most every 50 ms / 500 messages), flushed
before any other event so server order is preserved; at most 10,000 are kept per execution.

**Memory budgets** (main, rows kept for export of each tab's latest execution): 256 MB per execution and 1 GB across
all tabs; beyond a budget rows are counted but not stored and the result is marked truncated. Memory is released when a
tab's results are replaced or its session closes. Long values are capped (text 4 Mi chars, binary 2 MiB).

## Persistence
JSON files in `app.getPath('userData')` via `ctx.storage` (`readJson`/`writeJsonAtomic`), each an envelope
`{version, data}` written tmp, fsync, rename, mode 0600, serialised per file. Corrupt files are moved aside; newer
versions are never overwritten by fallbacks.

| File | Owner | Content |
|---|---|---|
| `settings.json` | settings | theme, editor, grid, formatting, history, privacy options |
| `connections.json` | connections | profiles, no passwords |
| `credentials.json` | connections | `safeStorage`-encrypted passwords only |
| `workspace.json` | workspace | `layout` and `tabs` sections (unsaved text only if `restoreUnsavedText`) |
| `history.json` | query-history | opt-in query history (SQL text and timings, no results) |
| `query-editor-files.json` | query-editor | allowlist of SQL file paths picked in dialogs (500 most recent) |

Logs: `userData/logs/main.log` (sanitised, no SQL/rows/secrets). Explorer expansion state is not persisted.
`SQLSTUDIO_USER_DATA_DIR` overrides userData in unpackaged builds (e2e isolation).

## Commands and menus
`src/app/contracts.ts` lists `APP_COMMANDS`. The native menu (`src/app/main/menu.ts`) emits `menu:command`;
`src/app/renderer/commands.ts` dispatches to handlers registered with `registerCommand(id, fn)`. Toolbar
buttons and Monaco keybindings call `runCommand(id, source)`. See ADR 0005 for accelerator/Monaco rules.

## Design system
- Tokens: `src/app/renderer/styles/tokens.css` (dark default + `[data-theme='light']`). Tailwind v4 `@theme`
  in `globals.css` maps them to semantic classes and **clears** default palettes/radii/type scale, so only
  tokens are usable: `bg-surface|sidebar|raised|hover|pressed|selected|input`, `text-primary|secondary|tertiary|faint|disabled`,
  `border-default|subtle|strong`, `accent`, `success|warning|error`, `env-*`; radii `rounded-control` (4px) /
  `rounded-menu` (6px); text `text-2xs|xs(11)|sm(12)|md(13)|lg(15)`; spacing unit 4px.
- Contrast: primary/secondary/tertiary text is >= 4.5:1 on app, sidebar, raised, hover and selected-row surfaces in
  both themes; `text-faint` (>= 3:1) is only for decorative glyphs (tree chevrons and type icons). Enforced by
  `tests/lint/tokens-contrast.test.ts`.
- Icons: lucide, 14px (15px for primary toolbar actions), stroke 1.75.
- Theme: `settings.theme` → main sets `nativeTheme.themeSource` (window background, `prefers-color-scheme`)
  and the renderer sets `<html data-theme>` (`useApplyTheme`). Monaco themes are generated from the same
  tokens (`defineMonacoTheme`).
- Fonts: system UI 12px; mono `ui-monospace, "SF Mono", "JetBrains Mono Variable", Menlo, monospace`
  (JetBrains Mono bundled via @fontsource-variable).
- Context rail: environment color = 2px rail left of the editor, 2px rule along the top of the tab, dot in the connection chip,
  hatched band + "Run on production" + tinted status cell for production. `envColor()` in `src/shared/environment.ts`.
- Primitives: `src/shared/ui` (shadcn approach, Radix via the `radix-ui` package), restyled — 24px controls.

## Build
electron-vite 6 (Vite 8 / Rolldown): main → `out/main/index.js` (ESM), preload → `out/preload/index.cjs`,
renderer → `out/renderer`. Monaco is imported as `monaco-editor/editor` + `features/register.all` + only the
`sql` language, with the editor worker via `?worker` (no CDN, no AMD loader).
