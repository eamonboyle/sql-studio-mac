# 0004 — Toolchain versions and pins

Status: accepted (M1, 2026-12-05)

| Package | Version | Note |
|---|---|---|
| electron | 45.6.1 (exact) | Node 24.23 / Chromium 156 inside |
| electron-vite | 6.0.0 | Vite 8 (Rolldown); `build.externalizeDeps`, `rolldownOptions` |
| vite | 8.4.1 | |
| react / react-dom | 19.3.1 | |
| typescript | **6.0.3 (pinned ~6.0)** | see below |
| typescript-eslint | 8.74.0 | peer `typescript >=4.8.4 <6.1.0` |
| eslint | 10.16.0 | flat config |
| tailwindcss / @tailwindcss/vite | 4.3.5 | |
| radix-ui | 1.8.2 | unified package, used by `src/shared/ui` |
| monaco-editor | 0.58.0 | ESM entry points `monaco-editor/editor`, `features/*`, `languages/definitions/*` |
| @tanstack/react-table | **9.3.1** | see below |
| @tanstack/react-virtual | 3.14.32 | |
| zustand 5.1.0 · zod 4.6.7 · tedious 20.4.3 · exceljs 4.4.0 · sql-formatter 15.10.0 | | |
| vitest 5.1.2 · @playwright/test 1.65.2 · electron-builder 26.18.0 · tsx 4.23.15 · prettier 3.10.2 | | |
| pnpm | 12.26.0 via corepack (`packageManager`) | not installed globally |

**TypeScript 6.0 instead of 7.0.** typescript-eslint 8.74 declares `typescript <6.1.0`, so TS 7 (native)
breaks typed linting. TS 6.0 is the newest compatible release. Note TS 6 removes `baseUrl`-less
non-relative `paths` (we use `./src/...`). Revisit when typescript-eslint supports TS 7.

**TanStack Table v9 (not v8).** v9 is the current stable major; its React adapter is `useTable({ features,
columns, data })` with explicit `tableFeatures({...})` (tree-shakeable features) and `table.FlexRender`.
The results grid is virtualised with `@tanstack/react-virtual` and mostly needs column models,
sizing and row models, which v9 supports; starting on v8 would mean a migration later. Owners: read
`node_modules/@tanstack/react-table/skills/getting-started/SKILL.md` and `migrate-v8-to-v9` — most
online examples are v8 (`useReactTable`, `flexRender`) and do NOT apply.
pnpm package "skills" permission for @tanstack/react-table is denied (`pnpm-workspace.yaml`); docs remain readable.

**pnpm build scripts.** Only `esbuild` is allowed to run install scripts; `electron-winstaller` denied.
Electron 45 has no postinstall: the binary downloads on first use (`node node_modules/electron/install.js`).
