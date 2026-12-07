# Progress

_Last updated: 2026-12-05 — V1 release candidate._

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
