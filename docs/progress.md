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

### Results grid: adaptive Find and exact TypeScript sorting

Kept the app in TypeScript. Find skips the old 120 ms delay for pastes and multi-character growth,
but groups typing until a 100 ms pause. Both grid and worker sorts precompute exact fixed-scale decimal
keys and UTC instants with separate 100 ns fractions. No new runtime, build tools, IPC or permission changes.

Compared production Electron builds against `763d976` on an Apple M6 with synthetic SQL Server results.
Times are medians [min–max] in ms after warm-up, alternating builds. Sort measures a header click through
one frame after the grid updates, including worker startup and transfer, excluding SQL execution. Two runs
with opposite launch order, seven samples each per build and case (14 per side):

| Rows | First local sort | Before | After |
|---:|---|---:|---:|
| 100,000 | Integer | 25.1 [23.2–32.5] | 25.0 [23.4–33.4] |
| 100,000 | Exact decimal | 66.6 [58.2–66.8] | 33.3 [32.4–41.2] |
| 100,000 | Datetimeoffset | 99.9 [91.3–100.0] | 41.7 [40.7–41.8] |
| 100,000 | Text | 66.7 [65.5–66.8] | 74.7 [66.6–75.0] |
| 300,000 | Integer | 49.5 [48.9–58.4] | 49.6 [48.9–57.5] |
| 300,000 | Exact decimal | 149.8 [141.4–166.7] | 66.7 [66.0–75.0] |
| 300,000 | Datetimeoffset | 258.3 [258.0–275.0] | 74.8 [66.7–75.0] |
| 300,000 | Text | 174.8 [173.7–175.0] | 175.0 [173.8–183.3] |

All 224 sorts passed worker, stable tie, reversal and clear checks. A separate comparison matched 172,808
indices across decimal scales 0–38, time scales 0–7, offsets and fallbacks. The decimal fixture stresses
values indistinguishable as doubles; typical prices need not see the same gain. Separate CPU samples showed
key preparation and stable index sorting still cost time; text remained dominated by locale comparison.
At 100k, text after datetimeoffset took one extra frame. With integers instead of timestamps preceding
text, both medians were 74.9 ms (before 66.6–75.0, after 66.7–75.0; seven per side). No consistent text win.

Find measures input through one frame after the count updates, seven samples per build on eight-column
results. The combined row sums four whole-term searches, one decimal sort and a CSV export per sample.
It excludes loading, typing and time between interactions.

| Rows | Operation | Before | After |
|---:|---|---:|---:|
| 10,000 | Whole term, ten hits | 133.2 [132.7–133.5] | 16.6 [16.4–17.4] |
| 100,000 | Whole term, ten hits | 158.2 [149.3–159.0] | 33.3 [33.2–34.0] |
| 100,000 | After last keystroke | 165.7 [164.2–168.3] | 147.6 [144.0–149.9] |
| 100,000 | Four searches + sort + CSV | 756.6 [748.0–789.3] | 207.1 [198.0–209.1] |

No failures across 28 measured workflows. Match counts, sorted rows and CSV fingerprints agreed.
Neither build completed intermediate searches during typing at 80 ms per character. Most of the gain
comes from removing idle time before whole-term searches, not accelerating SQL, CSV or the scan itself.
Local evidence: `artifacts/verification/sort-typescript{,-reversed,-text-control}.json` and
`find-typescript-{10000,100000}.json`.

### Shelved Rust experiments

These are historical comparisons under different machine load. Compare within each experiment, not
against the later TypeScript timings above. Neither prototype is part of the app.

Compared the second-pass TypeScript worker with a Rust/Wasm worker in production Electron on an Apple M6.
Two alternating comparisons, each with one warm-up and seven measured runs per case per build. Both ran under
substantial background load (one-minute load averages 19.0 and 18.2 on 12 logical cores). Times below are
pooled medians [min–max] in ms, from the sort button click through one frame after the updated grid. This
includes worker startup, transfer, sorting and rendering, not SQL execution or loading. The extra frame differs
from the earlier measurements above. The data contained duplicates and NULLs; the decimals deliberately share
a magnitude where a double alone cannot distinguish them. Ordinary prices may behave differently.

| Loaded rows | Column | TypeScript | Rust build |
|---:|---|---:|---:|
| 100,000 | Integer | 33.3 [30.8–41.2] | 31.8 [25.1–37.9] |
| 100,000 | Exact decimal | 87.1 [81.6–128.7] | 41.0 [40.2–49.8] |
| 100,000 | Datetimeoffset | 149.1 [124.0–158.3] | 40.2 [32.2–41.7] |
| 100,000 | Text (control) | 99.2 [90.8–108.8] | 99.3 [89.8–115.8] |
| 300,000 | Integer | 66.3 [58.4–91.4] | 49.2 [40.2–62.5] |
| 300,000 | Exact decimal | 249.7 [215.4–308.2] | 82.7 [74.3–93.2] |
| 300,000 | Datetimeoffset | 425.1 [383.2–525.8] | 66.8 [57.9–83.3] |
| 300,000 | Text (control) | 274.7 [241.6–474.3] | 282.7 [250.0–361.8] |

All 224 first sorts, reversals and clears completed with zero failures. The benchmark verified Rust ran
on all 84 eligible requests and nowhere else. Cached reversals stayed similar (16.8 vs 16.6 ms median)
and the median longest frame gap was 9.4 ms on both sides. No clear change for text or 100k integers.

The largest wins are from avoiding per-row Date/ISO allocations and repeated exact string comparisons.
A separate Node-only diagnostic used numeric keys in JavaScript too. At 300k rows the isolated medians
[range] over seven runs were:

| Column | Original JS | Numeric-key JS prototype | Rust/Wasm incl. bridge |
|---|---:|---:|---:|
| Integer | 83.8 [68.7–92.1] | 64.3 [46.2–92.3] | 24.5 [21.3–31.2] |
| Exact decimal | 373.7 [346.1–746.7] | 110.6 [96.6–153.4] | 80.3 [57.9–95.1] |
| Datetimeoffset | 531.2 [466.5–678.8] | 81.5 [53.7–89.5] | 54.5 [46.2–71.6] |

The diagnostic assumed canonical inputs and checked both full index arrays. Node timings under variable
load are not a breakdown of Electron elapsed time. Numeric keys recover much of the improvement without
Rust, and the tuned timestamp ranges overlap. The experimental worker grew from 2.7 to 45.4 kB, and Wasm
linear memory reached 19.9–27.5 MiB for these 300k sorts (not total app memory or a net memory delta).

A separate native results process also handled search, storage and CSV. With 100k rows, four searches,
a sort and CSV took 742 ms on the Wasm baseline, 208 ms with adaptive Find alone, 613 ms with the native
process alone and 97 ms with both (medians of seven). Adaptive timing captured about 83% of the combined
savings. The prototype kept the existing row stores, assumed a fixed schema and lacked full locale,
sorted-view and cancellation support. It did not establish an app-wide memory saving. Local report and
raw data: `artifacts/verification/SQL-Studio-results-engine.pdf`, `results-engine-*.json`, `sort-comparison*.json`.

### Decisions requiring coordination

`src/app/main/storage.ts` (shared app shell): release the per-file write queue on either outcome without
creating an unhandled rejection. Clean up temporary files on serialization, write and sync failures as well
as rename failures. No change to the persisted format or IPC contracts.

## Status

All milestones are complete. V1 is verified locally against a real SQL Server test instance.
The performance improvements above are included in 0.1.2.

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

## Original V1 verification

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
| CI (`.github/workflows/ci.yml`) | Not run until the first push; see [CI runs](https://github.com/eamonboyle/sql-studio-mac/actions/workflows/ci.yml) |

## Limitations

See [product.md](product.md#known-limitations); V2 candidates are listed there. The build is not notarised and
Gatekeeper needs right-click > Open. Open/save dialogs and the keychain are stubbed or mocked in e2e.
