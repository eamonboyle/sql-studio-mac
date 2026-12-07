# 0009 — Exact numeric precision and datetimeoffset with tedious

Status: accepted — **patched tedious, opt-in option, exact values** (supersedes the M4 "driver limitation, disclosed"
decision)

**Context.** The brief forbids silent numeric precision loss and timezone conversion. Stock tedious 20.4.3
(`lib/value-parser.js`) decodes:
- `decimal`/`numeric`: the unscaled integer as a JS number, returned as `value * sign / 10^scale` — a double;
- `money`: `(low + 2^32 * high) / 10000` — a double; `smallmoney`: `int32 / 10000`;
- `datetimeoffset`: reads and **discards** the offset (`readUInt16LE` result unused) and returns the UTC instant;
- `bigint` is already a string (`readBigInt64LE(...).toString()`); `time`/`datetime2` keep the 100 ns remainder in
  `nanosecondsDelta` (exact: verified for `02:30:00.1234567`, `23:59:59.9999999`, `9999-12-31 23:59:59.9999999`).
tedious has no option or hook for raw values (checked the 20.x options and changelog) and the readers are
module-private, so they can't be wrapped from outside.

Measured with stock tedious (`dbo.TypeSamples`, SQL Server 2025):
| Stored | stock tedious | Patched (what we show) |
|---|---|---|
| decimal(38,10) `12345678901234567890.1234567890` | `12345678901234567000` | `12345678901234567890.1234567890` |
| decimal(38,10) `-9999999999999999999999999999.9999999999` | `-1e28` | `-9999999999999999999999999999.9999999999` |
| numeric(18,4) `99999999999999.9999` | `100000000000000` | `99999999999999.9999` |
| money `922337203685477.5807` | `922337203685477.6` | `922337203685477.5807` |
| datetimeoffset `2024-02-29T23:59:59.1234567-08:00` | Date `2024-03-01T07:59:59.123Z` + delta | `2024-02-29 23:59:59.1234567 -08:00` |

**Decision.** Vendor a small `pnpm patch` of tedious (`patches/tedious@20.4.3.patch`, registered under
`patchedDependencies` in `pnpm-workspace.yaml` — pnpm 10+ keeps settings there, not in package.json; the lockfile
records the patch hash). The patch adds a connection option **`exactValues`** (boolean, default `false`, validated
like tedious' other options). Only when it is `true`:
- `decimal`/`numeric` → exact decimal string built with BigInt from the 4/8/12/16-byte magnitude + sign byte, with
  exactly `scale` fraction digits (`1.5000`, `0.0000000001`, `-0.0001`; never `-0`);
- `money`/`smallmoney` → exact string with 4 fraction digits (`922337203685477.5807`, `-0.5000`), as SSMS shows;
- `datetimeoffset(n)` → `'YYYY-MM-DD HH:MM:SS[.f{n}] ±hh:mm'` in the stored offset's local time (as SSMS shows),
  computed with integer arithmetic (no JS Date, no machine time zone);
- `sql_variant` holding any of these gets the same treatment (same readers). Inside `sql_variant` only (a column of
  these types carries metadata the app formats itself), `date` → `'YYYY-MM-DD'`, `time(n)` → `'HH:MM:SS[.f{n}]'`,
  `datetime2(n)` → `'YYYY-MM-DD HH:MM:SS[.f{n}]'`, `smalldatetime` → `'YYYY-MM-DD HH:MM:SS'` (stock tedious returns a
  Date the app can't tell apart from datetime) and `real` → the shortest number that round-trips through float32
  (`0.1`, not `0.10000000149011612`).
- DONE events (`done`, `doneInProc`, `doneProc`) get the token's `curCmd` as an extra last argument (always, it is
  invisible to existing listeners), so `rowsAffected` can exclude SELECT counts but include DML with `OUTPUT`.
With the option off tedious behaves exactly as upstream (unit-tested), so nothing else is affected.

Patch contents (all in `node_modules/tedious/lib`):
- `exact-values.js` (+`.d.ts`) — new: `readExactNumeric`, `readExactMoney`, `readExactSmallMoney`,
  `readExactDateTimeOffset`, `formatScaled`, `formatDateTimeOffset`, `shortestReal` and the `readExactVariant*`
  readers (Date, Time, DateTime2, SmallDateTime, Real). Bounds use the token helpers, so a truncated
  value still throws `NotEnoughDataError` and the streaming parser waits for more data.
- `value-parser.js` — `readNumeric`, `readMoney`, `readSmallMoney`, `readDateTimeOffset` take `options` and delegate
  to `exact-values.js` when `options.exactValues`; their call sites in `readValue` and `readVariant` pass `options`.
  `readVariant`'s Date/Time/DateTime2/SmallDateTime/Real cases use the `readExactVariant*` readers when set.
- `token/handler.js` — `onDone`/`onDoneInProc`/`onDoneProc` pass `token.curCmd` as the last event argument;
  `request.d.ts` — the listener/emit types.
  `readValue` is the only decoder for fixed-length values (ROW, NBCROW and RETURNVALUE tokens all call it).
- `connection.js` — `exactValues: false` default + boolean validation; `connection.d.ts`/`token/stream-parser.d.ts`
  — the option's types.

App wiring: `buildTediousConfig` sets `exactValues: purpose === 'query'` (query-tab connections only; metadata and
test connections keep tedious defaults). `convert.ts` passes the strings through. `ColumnInfo.precisionWarning`
stays in the contract but is no longer set; the double/Date fallbacks (lossy message, `+00:00`) remain only for an
unpatched driver. Exports get the exact strings (XLSX: ≤15 significant digits → number with a scale/`0.0000`
format, otherwise text).

**Guard.** `src/features/query-execution/main/tedious-patch.test.ts` fails loudly if the installed tedious version is
not `PATCHED_TEDIOUS_VERSION`, if `pnpm-workspace.yaml` doesn't register the patch, or if the patch isn't applied;
it also unit-tests the decoders with crafted TDS buffers (every decimal storage size, 10^38-1, scale 38, money
min/max, offsets -14:00…+14:00 crossing midnight, truncated buffers, and the unchanged default behaviour).
`tests/integration/query-execution.test.ts` asserts the exact strings end to end against SQL Server.

**Upgrading tedious.** pnpm won't apply `tedious@20.4.3.patch` to another version, and the guard test fails.
1. `corepack pnpm patch tedious@<new> --edit-dir .tedious-patch` (inside the repo, never /tmp).
2. Re-apply the changes listed above (copy `lib/exact-values.js` from the old patch; re-check that `readValue`/
   `readVariant` are still the only decimal/money/datetimeoffset decoders: `grep -rn "readNumeric\|readMoney\|
   readDateTimeOffset\|readValue\|readVariant" lib`; re-add the `curCmd` argument in `token/handler.js`), then
   `corepack pnpm patch-commit "$PWD/.tedious-patch"` and delete the old patch entry/file.
3. Bump `PATCHED_TEDIOUS_VERSION`, run `corepack pnpm test` and `corepack pnpm test:integration`.
If tedious ever ships exact decimals/offsets natively, drop the patch and map its option instead.

**Limitations.** The patch is ours to maintain on every tedious bump. The source maps inside the patched files are
not regenerated (stack traces in them may be off by a few lines). Exact values are strings, so anything doing math
on them must use decimal arithmetic.
