# Progress

_Last updated: 2026-12-14 — performance and reliability review._

## Performance and reliability review

Local production builds compared with the pre-change checkout, using isolated Electron profiles and synthetic data.
Medians are specific to these workloads, not estimates of SQL Server execution speed.

| Workload | Before | After |
|---|---:|---:|
| Launch to ready (7 alternating launches per build) | 581 ms | 512 ms |
| Fetch 10 more filtered history pages over IPC (200 entries/page, 100,000 entries, 7 runs) | 46.6 ms | 2.4 ms |
| Sort 100,000 high-precision decimals (header click to next frame, 10 sorts) | 240 ms | 54 ms |
| Sort 100,000 prices with 50 distinct values (same method) | 73 ms | 15 ms |

Find now visits 100,000 rows instead of 1,050,000 across 20 completed 5,000-row updates. Large selections
no longer require sorting every selected row index. History saves remain pending on failure and shutdown waits
for an in-flight write. ExcelJS loads on demand.

### Second pass: editor and grid responsiveness

Compared the first-pass and second-pass production builds locally with fresh profiles. Frame gaps are the longest
intervals between renderer animation frames, not the elapsed time to complete an operation.

| Workload | First pass | Second pass |
|---|---:|---:|
| Launch to ready (median of 7 alternating launches each) | 460 ms | 422 ms |
| First connection after launch (same runs) | 94 ms | 137 ms |
| Autocomplete qualifier check, 12,000-character identifier (isolated, median of 7) | 66 ms | 0.01 ms |
| Format 2,500 statements (worst frame gap across 4 commands) | 181 ms | 16 ms |
| First local sort of 300,000 shuffled text values (worst frame gap) | 163 ms | 10 ms |
| Reverse that sort (click to visible result) | 142 ms | 9 ms |

Loading tedious on demand moves some launch time to the first connection. The bundled workers keep input
responsive rather than making the initial operation finish sooner: the first sort took 165 → 200 ms and the
first format took 175 → 202 ms. The grid reuses both index orders without reordering the original data.

### Decisions requiring coordination

`src/app/main/storage.ts` (shared app shell): release the per-file write queue on either outcome without
creating an unhandled rejection. Clean up temporary files on serialization, write and sync failures as well
as rename failures. No change to the persisted format or IPC contracts.

## Status

All milestones are complete. V1 is verified locally against a real SQL Server test instance; nothing has been pushed.

| Milestone | Status | Notes |
|---|---|---|
| M1 Foundation (shell, security, IPC, themes, packaging) | Complete | ADR 0001-0006 |
| M2 Connections | Complete | SQL + NTLM profiles, `safeStorage` credentials |
| M3 Explorer + schema inspector | Complete | lazy tree, search, inspector |
| M4 Query editor + execution | Complete | tab sessions, GO batches, cancel, messages |
| M5 Results grid + exports | Complete | streamed grid, CSV/XLSX |
| M6 History, files, settings, workspace restore | Complete | history is opt-in |
| M7 Reviews, acceptance, packaging | Complete | acceptance 20/20, visual set, demo video |

## Decisions

[0001 tedious direct](decisions/0001-tedious-direct.md) · [0002 IPC contracts](decisions/0002-ipc-contracts.md) ·
[0003 JSON persistence](decisions/0003-json-persistence.md) · [0004 version pins](decisions/0004-version-pins.md) ·
[0005 shortcuts vs Monaco](decisions/0005-shortcuts-and-monaco.md) · [0006 packaging](decisions/0006-packaging.md) ·
[0007 GO batches](decisions/0007-go-batches.md) · [0008 tab session context](decisions/0008-tab-session-context.md) ·
[0009 numeric precision](decisions/0009-numeric-precision.md)

## Verification status

Run output is written locally to `artifacts/verification/` (git-ignored). Details and the
acceptance checklist: [verification.md](verification.md).

| Check | Result |
|---|---|
| `lint`, `typecheck`, `format:check` | Passed |
| `test` (unit) | Passed: 427 tests, 45 files |
| `test:integration` (real SQL Server) | Passed: 80 tests, 9 files |
| `build` | Passed |
| `test:e2e` (all specs incl. acceptance and visual) | Passed: 38 tests, run twice, no flakes |
| `package:mac` + `package-smoke` | Passed (ad-hoc signed, hardened runtime, launches) |
| Acceptance walkthrough (brief section 23) | 20 Passed against the built app in `out/` |
| Acceptance walkthrough on the packaged app | Not Run (the packaged app cannot be automated) |
| CI (`.github/workflows/ci.yml`) | Not Run (never pushed) |

## Limitations

See [product.md](product.md#known-limitations); V2 candidates are listed there. The build is not notarised and
Gatekeeper needs right-click > Open. Open/save dialogs and the keychain are stubbed or mocked in e2e.
