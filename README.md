# SQL Studio

A fast, secure, macOS-first desktop client for Microsoft SQL Server, built for backend engineers who live in SSMS today.
Electron + React + Monaco + tedious. Local-first: no backend, no accounts, no telemetry.

![SQL Studio: query results for a join, with the database explorer on the left](screenshots/09-query-results-dark.png)

## Features

- **Connections**: SQL and NTLM authentication, encrypt / trust-certificate options, query timeout, environment tag
  (production is visibly marked and asks for confirmation before running), several servers at once. Passwords are
  stored only if you ask, encrypted with Electron `safeStorage` (macOS Keychain).
- **Explorer**: lazy tree of databases, tables, views, procedures and functions, search, context menus
  (Select top N rows, scripts, view definition, new query), schema inspector (columns, keys, indexes, definitions).
- **Query editor**: Monaco with T-SQL highlighting, tabs that each own a connection, database and session
  (temp tables, `USE` and transactions persist per tab), `GO` batches, run selection, cancel, formatting,
  autocomplete from live metadata, SQL file open/save, tabs restored on relaunch.
- **Results**: streamed, virtualised grid with multiple result sets, SSMS-style messages and errors with line mapping,
  preview row limit (always disclosed), local sort and find, value inspector, copy as Excel-ready TSV.
- **Exports**: CSV (formula-injection safe) and XLSX, streamed to disk, cancellable.
- **History** (opt-in), settings, light/dark themes, keyboard shortcuts, persisted layout.

## Requirements

- macOS on Apple Silicon (arm64). Other platforms are not packaged or tested.
- Node.js 22+. pnpm is pinned through `packageManager`; use `corepack pnpm <script>` (no global install needed).

## Setup

```sh
corepack enable          # or prefix every command with `corepack pnpm`
corepack pnpm install
corepack pnpm dev        # electron-vite with hot reload
```

### Test database

Integration and e2e tests run against a real, disposable SQL Server; nothing is mocked. Create a git-ignored
`.env.test.local` with `SQLSTUDIO_TEST_SERVER`, `SQLSTUDIO_TEST_PORT`, `SQLSTUDIO_TEST_USER`,
`SQLSTUDIO_TEST_PASSWORD`, `SQLSTUDIO_TEST_DATABASE` (must match `sqlstudio_test*`) and
`SQLSTUDIO_TEST_TRUST_CERT=1` for self-signed servers. Then `corepack pnpm db:setup` creates and fills the fixture
database (see `tests/fixtures/README.md`). Scripts refuse non-local servers unless `SQLSTUDIO_TEST_ALLOW_REMOTE=1`.

A local server via Docker works, for example:

```sh
docker run -e ACCEPT_EULA=Y -e MSSQL_SA_PASSWORD='<strong password>' -p 1433:1433 -d mcr.microsoft.com/mssql/server:2022-latest
```

On Apple Silicon the x64 image runs under emulation (slow to start, can be unstable); an isolated remote x64
instance is a good alternative. Never point tests at staging or production. Integration tests skip with a message
when `.env.test.local` is missing.

## Commands

| Command (`corepack pnpm <script>`) | What                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------ |
| `dev` / `build`                    | develop with HMR / production build to `out/`                                  |
| `lint` / `typecheck`               | ESLint (including process-boundary rules) / tsc for node, web and e2e          |
| `format` / `format:check`          | Prettier write / check                                                         |
| `test`                             | unit tests                                                                     |
| `test:integration`                 | real SQL Server tests (needs `.env.test.local`)                                |
| `test:e2e`                         | build + Playwright driving the built Electron app; `test:e2e:only` skips build |
| `verify:changed`                   | checks only what changed vs the base branch (see AGENTS.md)                    |
| `verify`                           | lint, format check, typecheck, unit, integration, build, e2e                   |
| `package:mac`                      | local arm64 `.app` + `.dmg` in `release/<version>/`                            |
| `db:setup`                         | create/refresh the fixture database                                            |

## Install (from a release)

1. Download `SQL Studio-<version>-arm64.dmg` from the repository's Releases page (Apple Silicon Macs only).
2. Open the DMG and drag **SQL Studio** to Applications.
3. Open it once. The build isn't notarised, so macOS says it can't verify the app. Click **Done**, then open
   **System Settings > Privacy & Security**, scroll to the message about SQL Studio and click **Open Anyway**.
   macOS remembers this choice. Don't disable Gatekeeper.

## Packaging

`corepack pnpm package:mac` produces `release/<version>/mac-arm64/SQL Studio.app` and a `.dmg`. The app is ad-hoc
signed with the hardened runtime; it is not signed with a Developer ID and not notarised, so first launch needs the
**Open Anyway** step above. `node scripts/package-smoke.mjs` checks the signature and that the packaged app starts
(ADR 0006). The smoke launch exits at once if SQL Studio is already running for the same user, because the app holds
a single-instance lock; quit it first.

## Security

- Sandboxed renderer with context isolation, strict CSP, blocked navigation and permissions; every IPC channel is a
  zod-validated contract on an allowlist.
- Credentials are encrypted with `safeStorage` (macOS Keychain) and never returned to the renderer.
- No telemetry and no remote content. Logs never contain SQL text, rows or passwords.
- User SQL is never retried automatically; production profiles are never reconnected silently.

## Known limitations

See [docs/product.md](docs/product.md#known-limitations). Highlights: rows beyond the preview limit are counted, not
stored; no Entra auth, execution plans or inline grid editing; the build is not notarised; NTLM is implemented but
not verified against a domain.

## Docs

- [AGENTS.md](AGENTS.md): contributor/agent guide (boundaries, IPC rules, ownership, definition of done)
- [docs/architecture.md](docs/architecture.md), [docs/product.md](docs/product.md), [docs/progress.md](docs/progress.md)
- [docs/verification.md](docs/verification.md), [docs/decisions/](docs/decisions/) (ADRs), [docs/reviews/](docs/reviews/) (security and SQL correctness reviews)
- [Screenshots](screenshots/README.md): a tour of every screen (regenerate with `corepack pnpm screenshots`)
- Per-feature notes in `src/features/<feature>/README.md`

## License

[MIT](LICENSE). Bundled third-party code keeps its own licenses (MIT, BSD, Apache-2.0, ISC and similar; run
`corepack pnpm licenses list --prod`). The JetBrains Mono font is under the SIL Open Font License 1.1. tedious is
shipped with a small patch (`patches/`) under its MIT license.
