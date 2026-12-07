# Verification

How SQL Studio is verified, the environment used, and the honest result of each layer.
Status vocabulary: **Passed**, **Failed**, **Not Run** (nothing is marked Passed unless it was executed).

Test output (screenshots, acceptance results, video, perf JSON, run logs) is written to `artifacts/`, which is
git-ignored: run the commands below to regenerate it locally. Curated product screenshots live in [`screenshots/`](../screenshots/).

## Layers and how to run them

| Layer | Command | Notes |
|---|---|---|
| Lint / types | `corepack pnpm lint` · `corepack pnpm typecheck` | ESLint boundaries + tsc (node, web, e2e) |
| Unit | `corepack pnpm test` | pure logic, no server |
| Integration (real SQL Server) | `corepack pnpm test:integration` | needs `.env.test.local`; only touches `sqlstudio_test*` |
| Feature e2e | `corepack pnpm test:e2e` (builds first) or `test:e2e:only` | Playwright drives the built app in `out/` with isolated userData |
| **Acceptance** (brief §23) | `corepack pnpm test:e2e:only tests/e2e/acceptance.spec.ts` | 20 steps through the real UI; writes `artifacts/verification/acceptance/results.json` + `step-NN.png` |
| **Visual** (brief §18) | `corepack pnpm test:e2e:only tests/e2e/visual.spec.ts` | 18 screens × 3 sizes → `artifacts/verification/screenshots/final/`; also records the demo video |
| Packaging | `corepack pnpm package:mac` then `node scripts/package-smoke.mjs` | local ad-hoc-signed `.app` + `.dmg`; smoke result in `artifacts/verification/acceptance/package.json` |

Playwright cannot drive the packaged app (fuses disable `ELECTRON_RUN_AS_NODE`/inspect, see ADR 0006), so UI verification runs against the same build in `out/`;
the packaged app is smoke-tested for launch only.

## Environment (this run)

| | |
|---|---|
| macOS | 27.2.1 (build 26B7131), Apple M6, arm64 |
| Node | v22.23.5 |
| Electron | 45.6.1 |
| Playwright | 1.65.2 |
| SQL Server | Microsoft SQL Server 2025 (RTM-CU11) (KB5129223) - 17.0.5065.9 (X64), local Docker container (x64 under emulation on Apple Silicon), fixture DB `sqlstudio_test` |
| Credential storage in e2e | **mock keychain** (`use-mock-keychain`): the encrypt/decrypt path runs, but not against the real macOS Keychain |

## Final run (release candidate)

Output of every command is in `artifacts/verification/final-run/` (`summary.json`, `<command>.txt`, `codesign.txt`; reproduce with
`node artifacts/verification/final-run/run.mjs`).

| Command | Result | Counts | Duration |
|---|---|---|---|
| `lint` / `typecheck` / `format:check` | Passed | - | 2.5 s / 3.0 s / 1.3 s |
| `test` (unit) | Passed | 427 passed, 0 failed, 0 skipped (45 files) | 2.9 s |
| `test:integration` (real SQL Server) | Passed | 80 passed, 0 failed, 0 skipped (9 files) | 22 s |
| `build` | Passed | - | 0.8 s |
| `test:e2e`, run 1 and run 2 (all specs incl. acceptance and visual) | Passed, Passed | 38 passed each, 0 failed, 0 flaky | 223 s / 222 s |
| `package:mac` | Passed | - | 25 s |
| `node scripts/package-smoke.mjs` | Passed | ad-hoc + hardened runtime signature, launches, quits cleanly | 14 s |

CI (`.github/workflows/ci.yml`: lint, format check, typecheck, unit) is **Not Run**: nothing was pushed.

## Acceptance checklist (brief §23)

Run against the built app and the real test server. Result: **20 Passed, 0 Failed, 0 Not Run** (`acceptance/results.json`).

| # | Step | Status | Evidence |
|---|---|---|---|
| 1 | Launch SQL Studio on macOS | Passed | built app, isolated userData, empty explorer |
| 2 | Create and save a connection | Passed | via the dialog; Test succeeded; saved with remember password |
| 3 | Connect to the server | Passed | connection row `connected` (double-click) |
| 4 | Browse accessible databases | Passed | `sqlstudio_test` + System databases listed |
| 5 | Expand tables, views, procedures | Passed | `sales.Orders`, `dbo.vw_CustomerOrders`, `dbo.usp_WithParams` visible |
| 6 | Inspect columns, keys, indexes | Passed | Columns (PK/FK/identity), Foreign keys, Indexes (PK + filtered `IX_Orders_Open`) |
| 7 | View a stored procedure definition | Passed | `CREATE PROCEDURE dbo.usp_WithParams` in the read-only editor |
| 8 | Right-click table → Select top 1000 rows | Passed | new tab with `SELECT TOP (1000)` on `[sales].[Orders]` |
| 9 | Execute the query | Passed | Select top **auto-runs** (documented exception); 5 rows, no Cmd+Enter needed |
| 10 | Inspect results | Passed | headers, 5 rows, NULL rendered distinctly (6 cells) |
| 11 | Copy selection for Excel | Passed | clipboard equals TSV of the 2×3 selection |
| 12 | Export CSV | Passed | stubbed save dialog; file read back (header + 5 rows) |
| 13 | Export XLSX | Passed | read back with exceljs (6 rows) |
| 14 | Open another tab | Passed | new tab inherits connection |
| 15 | Different database, first tab unaffected | Passed | tab 3 on `master` ran `SELECT DB_NAME()`; tab 2 kept `sqlstudio_test`, SQL and 5-row results |
| 16 | Cancel a long-running query | Passed | `EXEC dbo.usp_Slow 30` cancelled in well under 1 s after Stop; `SELECT 1` then succeeded on the same tab |
| 17 | Useful SQL Server errors | Passed | `Msg 208, Level 16, State 1, Line 1` in Messages; clicking moved the cursor Ln 3 → Ln 1 |
| 18 | Save a SQL file | Passed | stubbed save dialog; bytes on disk equal the editor text |
| 19 | Reopen from history | Passed | enabled in Settings > Privacy; entry reopened in a new tab, not executed |
| 20 | Close/relaunch, safe prefs retained | Passed | explorer width, theme, history setting, tab titles, profiles restored; nothing auto-connected (incl. production); 67 userData files scanned, password not present |

Limits of this evidence (not hidden): native open/save dialogs are stubbed; the keychain is the mock one; the walkthrough is against `out/`, **not** the packaged `.app`
(the packaged UI walkthrough of §23 is **Not Run** because the packaged build cannot be automated); layout persistence was driven by dragging the real separator; the
production profile used for step 20 was saved through IPC and points at the same test server.

## Visual verification (brief §18)

`artifacts/verification/screenshots/final/<nn>-<name>-<theme>-<w>x<h>.png` (60 files, list in `index.json`). Dark at 1280×800, 1440×900, 1920×1080 for every screen; light variants of #3, #9, #11 at 1440×900;
#16 is light at all three sizes and #17 dark at all three; #18 has two shots (`production-run-confirm`, `production-indicators`). Window content size is set exactly with `BrowserWindow.setContentSize`.

| # | Name | # | Name |
|---|---|---|---|
| 01 | initial-launch | 10 | multiple-result-sets |
| 02 | new-connection-dialog | 11 | sql-error-messages |
| 03 | connected-explorer | 12 | large-result-set |
| 04 | expanded-hierarchy | 13 | export-menu |
| 05 | schema-inspector | 14 | query-history |
| 06 | stored-procedure-definition | 15 | settings |
| 07 | editor-syntax-highlighting | 16 | light-theme |
| 08 | multiple-tabs | 17 | dark-theme |
| 09 | query-results | 18 | production-run-confirm, production-indicators |

Multi-line SQL in the screenshots is pasted through the clipboard (typing multi-line text via `insertText` produced a staircase of auto-indent, a test-input artifact, not a product defect).

### Visual review

Every 1440×900 screenshot was viewed, plus samples at 1280×800 (#4, #10, #13) and 1920×1080 (#14, #18). Overall the dark and light themes are consistent and clean; environment rail, hatch strip,
"Run on production" button and status-bar chip make production unmistakable; error styling, NULL italics, right-aligned numbers and monospace grid read well. Findings, most important first:

1. **(Fixed: custom icon in build/icon.svg → icon.icns)** ~~Packaged app uses the default Electron icon~~ (electron-builder: "default Electron icon is used"). Not visible in screenshots but the first thing a user sees in the Dock/Finder; contradicts "visually polished". (Medium)
2. **Monaco draws a boxed glyph around non-ASCII characters inside SQL strings** — the en dash in `N'Open order – needs shipping'` (#07 line 14) is flagged by Monaco's unicode highlighting. Legitimate Unicode in `N''` literals will look like an error to users; consider disabling `unicodeHighlight.ambiguousCharacters/nonBasicASCII` in the SQL editor options. (Medium)
3. **Explorer scroll leaves a half-clipped row under the sticky filter box** after expanding (#4, #5, #6: a database row cut at the top edge). Cosmetic but visible in three required shots. (Low–medium)
4. **History panel rows truncate the useful context**: second line shows `Local development · s…` so the database is never readable at the default 260px width (#14); the Connection/Database/Status filter placeholders are low-contrast on the dark surface. (Low–medium)
5. **Messages "Completion time" is a raw UTC ISO timestamp** (`2026-12-05T11:26:43.674+00:00`, #11) – readable but unfriendly next to SSMS-style local time. (Low)
6. **Production profile row truncates the host** (`loca…`) while the fixed "Production" label keeps its width (#3, #4); fine, but the host is the second thing a user checks on a production row. (Low)
7. **Query tabs show two dots** (connection status leading, unsaved trailing) on every tab that has run SQL; the trailing dot is low contrast and the pair is ambiguous at a glance (#8–#13). (Low)
8. **Short queries leave a large empty editor** at 1920×1080 (editor/results split stays 55/45, #14, #18); a user-adjustable splitter exists, so this is a default-ratio observation only. (Low)
9. Screenshots showed other databases on the shared test server. Fixed for shared screenshots: `corepack pnpm screenshots` connects as a login that can only see the test database and fails if any other database name is on screen. (Housekeeping)

No clipping of controls, overlapping text, or theme contrast failures were found in the dialogs, inspector, settings, export menu or production confirmation at any of the three sizes sampled.

### Review fixes (frontend/UX pass)

Re-captured after the fixes (`corepack pnpm test:e2e -- tests/e2e/visual.spec.ts`); 1440×900 set viewed in full, 1280×800 and
1920×1080 sampled in both themes. Status of the findings above:

1. App icon: `build/icon.icns` (source `build/icon.svg`, `node scripts/build-icon.mjs`), wired as `mac.icon`. Fixed.
2. Confusable-character boxes: Monaco flags them in code only (`SQL_UNICODE_HIGHLIGHT`), never in strings/comments; em/en
   dash, emoji, CJK, Arabic, Greek and Cyrillic render in `N''` literals (`screenshots/m4-editor-unicode-{dark,light}.png`,
   `editor.spec.ts`). Fixed.
3. Half-clipped explorer row: scrolling (and resizing) settles on a row edge; keyboard reveal stays on the row grid. Fixed.
4. History rows: title is the first code line, database keeps its width, failed rows show only a red status icon, the
   Connection filter is 24px, placeholders use the new tertiary (>= 4.5:1). Fixed.
5. Completion time: local time with offset (query-execution + Messages fallback). Fixed.
6. Production row: the address shows only when a few characters fit; the row tooltip has name and address. Fixed.
7. Tab dots: environment is a 2px top rule; the end slot is the unsaved dot, replaced by × on hover. Fixed.
8. Editor/results default split is 50/50. Fixed (default only; persisted layouts keep their ratio).
9. Shared-server database names: not changed (test server content). Open.

Also: keyboard-only core loop (`tests/e2e/keyboard.spec.ts`), docked schema inspector, contrast tokens with
`tests/lint/tokens-contrast.test.ts`, Help ▸ Keyboard Shortcuts, no '·'-joined strings or '→' details, 14px/1.75 icons.

## Demo video

`artifacts/verification/video/sql-studio-demo.webm` — 72 s, 1440×900, VP9, recorded with Playwright's Electron `recordVideo` (works with the bundled ffmpeg; the recorder is `tests/e2e/visual.spec.ts` "records the demo video").
Flow: new connection dialog → test → save/connect → expand → inspector (columns, indexes) → Select top 1000 → results → CSV export toast → second tab on `master` (first tab unchanged) → `usp_Slow 30` cancelled → `SELECT 1` → Msg 208 error (click-to-line) → History → reopen in new tab. Deliberate 1–3 s pauses between actions.

## Packaging (local, macOS arm64)

`corepack pnpm package:mac` (≈27 s) produced, in `release/0.1.0/`:

| | |
|---|---|
| App | `mac-arm64/SQL Studio.app` — 295 MB on disk, Mach-O thin **arm64** |
| DMG | `SQL Studio-0.1.0-arm64.dmg` — 127 MB, `hdiutil verify` checksum valid |
| Signature | **ad-hoc** (`Signature=adhoc`, no Team ID), `codesign --verify --deep --strict` passes; not notarised |
| Gatekeeper | `spctl --assess` → *rejected* (expected for ad-hoc/un-notarised); other Macs need right-click → Open. Not bypassed. |
| Icon | custom SQL Studio icon (build/icon.icns) |

`node scripts/package-smoke.mjs` (launches the packaged binary with the default userData dir, which did not exist beforehand and was removed afterwards): **Passed** —
`app.start` logged (`e2e:false, dev:false`), process alive after 10 s, 1 window of 1280×800 (counted with CoreGraphics via `osascript -l JavaScript`; no Accessibility permission needed), graceful quit (`tell application … to quit`, exit code 0).
Details: `artifacts/verification/acceptance/package.json`. Not verified: running the §23 workflow in the packaged app (cannot be automated), Keychain-backed credential storage in the packaged app, notarised distribution.

## Product bugs found by this suite

None of the 20 acceptance steps failed. The visual findings above are the defects found; none were fixed here (product code is out of scope for this pass).
