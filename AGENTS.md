# AGENTS.md — SQL Studio

Canonical guide for humans and agents. `CLAUDE.md` points here. Keep it under 150 lines.

## Purpose
SQL Studio is a fast, secure, macOS-first **SQL Server** desktop client (Electron + React + Monaco + tedious).
Local-first: no backend, no telemetry, no cloud. Product brief: `docs/product.md`. Architecture: `docs/architecture.md`.

## Repo map
```
src/app/main/        Electron main: window, security, menu, logger, storage, IPC registration (ipc.ts)
src/app/preload/     Sandboxed preload: exposes window.sqlStudio {invoke,on,platform} over a frozen allowlist
src/app/renderer/    Shell: App.tsx, layout/ (TitleBar, Workspace, StatusBar), commands.ts, styles/tokens.css
src/app/contracts.ts App-level IPC (menu:command, app:info) + command ids
src/features/<f>/    contracts.ts (isomorphic) · main/ (privileged) · renderer/ (UI + zustand store) · README.md
src/shared/ipc/      defineInvoke/defineEvent, channels.ts allowlist, main/router (handle/emit), renderer/client (ipc)
src/shared/ui/       Owned shadcn-style primitives restyled to our tokens (Button, Dialog, menus, Tabs...)
src/shared/types/    AppError and other isomorphic types · src/shared/environment.ts env colors
tests/integration/   Vitest against the real test SQL Server (.env.test.local) · tests/e2e/ Playwright Electron
tests/fixtures/, scripts/db/  Fixture DB + setup/guard scripts
docs/                architecture.md, product.md, progress.md, verification.md, decisions/ (ADRs), reviews/ (V1 security + SQL reviews)
scripts/             verify-changed.mjs, package-smoke.mjs, build-icon.mjs, db/ · .github/workflows/ci.yml (lint, format, typecheck, unit)
artifacts/            git-ignored local test output (e2e screenshots, acceptance results, video, perf JSON)
screenshots/          curated product screenshots (`pnpm screenshots`, test database only)
```

## Feature ownership
| Feature | Owns | Main entry |
|---|---|---|
| connections | profiles, safeStorage credentials, tedious connection lifecycle, connection dialog | `registerConnectionsIpc` |
| database-explorer | metadata queries, lazy tree, search, context menus | `registerDatabaseExplorerIpc` |
| schema-inspector | columns/keys/indexes/definitions views | `registerSchemaInspectorIpc` |
| query-editor | Monaco, tabs, toolbar, formatting, autocomplete, SQL file open/save (path allowlist `query-editor-files.json`) | `registerQueryEditorIpc` |
| query-execution | per-tab QuerySession, GO splitting, streaming ExecutionEvents, cancel, messages | `registerQueryExecutionIpc` |
| query-results | virtualised grid, result sets, selection/copy (renderer only) | — |
| query-history | opt-in history store + UI | `registerQueryHistoryIpc` |
| exports | CSV/XLSX export | `registerExportsIpc` |
| workspace | layout and tab persistence (`workspace.json`; query-editor writes the `tabs` section) | `registerWorkspaceIpc` |
| settings | `settings.json`, settings dialog, theme | `registerSettingsIpc` |
| app shell (`src/app`, `src/shared`) | architecture/security owner — coordinate before changing | — |

Each persisted file has one owning feature (`settings`, `connections`+`credentials`, `workspace`, `history`, `query-editor-files`); a feature may
write another feature's section only through that feature's contract. Edit only your feature folder. Shared edits allowed without coordination: **your block** in
`src/shared/ipc/channels.ts`, and new commands in `APP_COMMANDS` (`src/app/contracts.ts`).
Anything else in `src/app` or `src/shared` → note it under "Decisions requiring coordination".

## Boundaries (enforced by ESLint `no-restricted-imports`, proven in `tests/lint/boundaries.test.ts`)
- **renderer** (`src/app/renderer`, `src/features/*/renderer`, `src/shared/ui`, `src/shared/ipc/renderer`):
  no `*/main/*`, no `electron`, `tedious`, `exceljs`, `dotenv`, no Node builtins. Talk to main via `ipc.invoke()`.
- **main** (`src/app/main`, `src/features/*/main`, `src/shared/ipc/main`): no renderer code, React, zustand, Monaco.
- **isomorphic** (`contracts.ts`, `src/shared/{types,sql,ipc/*.ts}`, `src/shared/*.ts`): zod + types only.
- **preload**: electron + `src/shared/ipc/{channels,bridge,errors}` only. No zod, no node modules.
- One zustand store per feature, co-located in that feature's `renderer/`. Cross-feature UI imports go
  through the feature's `renderer/index.ts`.

## IPC security rules
- Every privileged operation is an explicit contract: `defineInvoke(channel, zodInput, output<T>())` or
  `defineEvent(channel, payload<T>())` in the feature's `contracts.ts`, plus the channel string in
  `src/shared/ipc/channels.ts` (`channels.test.ts` fails if they drift).
- Handlers use `ctx.handle(contract, async (input, { sender }) => output)`. `handle` already validates the
  sender (our window, top frame, our origin) and the zod input; throw `IpcError({code, kind, message})` for
  user-facing errors. Unknown errors become a generic `internal` error — no stack traces reach the renderer.
- Never return passwords in any output/view type. Passwords only travel renderer→main as input.
- No generic fs/shell/exec channels. File operations go through dialogs opened by main.
- Logs: `ctx.log.info('feature.event', { smallScalars })`. Never log SQL text, rows, passwords,
  connection strings. The logger redacts/omits as a safety net, not as permission.
- No remote content: no CDN, no remote fonts, no `shell.openExternal` except validated https links.

### Adding an IPC channel (example)
```ts
// 1. src/shared/ipc/channels.ts → add 'exports:csv' to the `// exports` block
// 2. src/features/exports/contracts.ts
export const exportCsv = defineInvoke('exports:csv',
  z.object({ tabId: z.string(), executionId: z.string(), resultIndex: z.number().int().min(0) }),
  output<{ saved: boolean; path?: string }>());
// 3. src/features/exports/main/index.ts
export function registerExportsIpc(ctx: MainContext) {
  ctx.handle(exportCsv, async ({ tabId, resultIndex }) => { /* dialog + stream to file */ return { saved: false }; });
}
// 4. renderer:  const res = await ipc.invoke(exportCsv, { tabId, executionId, resultIndex });
```
Events: `ctx.emit(queryEvent, payload)` in main; `const off = ipc.on(queryEvent, cb)` in renderer.

## SQL Server safety rules
- Automated tests only touch databases named `sqlstudio_test*`; destructive ops call `assertTestDatabase`
  (`scripts/db/guard.ts`) first. Test server config lives in `.env.test.local` (never commit/print it).
- Never point tests or scripts at staging/production servers. Synthetic data only.
- **Never auto-retry user SQL.** Retrying connection *establishment* is fine; re-running statements is not.
- One dedicated connection per query tab; metadata uses its own serial connection; never shared.
- Do not silently reconnect to production profiles.
- tedious is patched (`patches/tedious@<v>.patch`, ADR 0009) for exact decimal/money/datetimeoffset values; bumping
  tedious means re-creating and re-validating that patch (the `tedious-patch.test.ts` guard fails until you do).

## Commands (`corepack pnpm <script>`; pnpm is not global)
| Script | What |
|---|---|
| `dev` | electron-vite dev (HMR renderer) |
| `build` | production build to `out/` |
| `lint` / `typecheck` | ESLint (boundaries) / tsc for node, web and e2e projects |
| `test` | unit tests (`src/**/*.test.ts(x)`, `tests/lint`) |
| `test:integration` | real SQL Server tests; skip with a message if `.env.test.local` is missing |
| `test:e2e` | build + Playwright Electron (`tests/e2e`); `test:e2e:only` skips the build |
| `format` / `format:check` | Prettier write / check (`*.md`, `artifacts/`, `patches/`, lockfile ignored) |
| `verify:changed` | **default during feature work**: prettier on changed files, eslint on changed code, typecheck, `vitest related`; full lint + typecheck + all unit tests if a config file changed |
| `verify` | lint, format check, typecheck, unit, integration, build, e2e (milestone/acceptance only) |
| `package:mac` | ad-hoc signed (hardened runtime) local arm64 `.app` + `.dmg` in `release/`; then `node scripts/package-smoke.mjs` |
| `db:setup` | create/refresh the fixture database |

## Verifying a single feature
1. `corepack pnpm verify:changed` — changed = commits since the base + uncommitted + untracked. Base: `--base <ref>` or
   `VERIFY_BASE`; else `git merge-base HEAD main` on a feature branch; on `main` the HEAD commit (`HEAD~1`).
   Config changes (package.json, lockfile, workspace file, tsconfig*, eslint/vitest/electron-vite config, `patches/**`, `*.css`) trigger the full run.
2. Feature unit tests next to the code: `corepack pnpm vitest run --project unit src/features/<f>`
3. Real-DB tests in `tests/integration/<f>.test.ts` using `describeDb` from `tests/integration/helpers.ts`.
4. UI: `tests/e2e/<f>.spec.ts` with `launchApp()` / `setTheme()` / `app.screenshot('m<N>-<f>-...')` from
   `tests/e2e/helpers/app.ts`; run `corepack pnpm test:e2e -- tests/e2e/<f>.spec.ts`. Look at the PNGs.

## Testing expectations
- Unit-test pure logic (parsers, converters, reducers). Integration-test anything that talks to SQL Server.
- E2E proves the user flow through the real built app; isolated userData, hidden window.
- Add tests for behaviour you introduce; don't test constants or framework behaviour.

## UI rules (see docs/architecture.md#design-system)
Tokens only (`bg-surface text-secondary border-default ...`); no hex in components. 12px UI text, mono only
for SQL/grid/definitions. Controls 24px, radius 4px; menus/dialogs 6px; panels 0. Icons 14–15px, stroke 1.5–1.75.
Transitions ≤120ms on hover/press/open only. Sentence case. The environment color (context rail) is the
only bold color element.

## Definition of done
Scoped behaviour implemented end-to-end through real IPC; `verify:changed` green; relevant integration/e2e
tests added and passing; screenshots inspected for UI work; feature README updated; no secrets, SQL text or
row data in logs; small local commits with the Co-authored-by trailer; `docs/progress.md` updated.
