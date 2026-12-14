# exports

Owns CSV and XLSX export of result sets. Main loads the ExcelJS streaming writer only after the user chooses
an XLSX destination, so startup, CSV exports and cancelled dialogs don't load ExcelJS.

- `contracts.ts` — `exports:csv {exportId, tabId, executionId, tabTitle?, resultIndex, options}`, `exports:xlsx {…, resultIndexes | 'all'}`,
  `exports:cancel {exportId}`, `exports:reveal {path}`, event `exports:progress {exportId, rowsWritten, totalRows}`.
  Saved results carry `path, fileName, rowsWritten, bytes`, `truncated`/`receivedRows` (preview) and, for XLSX, `sheetNames,
  truncatedSheets, truncatedCells`; a cancelled dialog or export returns `{status:'cancelled'}`. The renderer never sends paths.
- `main/index.ts` — `registerExportsIpc(ctx)`; `main/service.ts` — `ExportService` (Electron-free; dialog, results source,
  progress sink injected). Results must be the tab's LATEST execution (`getExecutionResults`), else error
  `results_unavailable` ("These results are no longer available. Run the query again to export."); SQL is never re-run.
  Rows go to the writers in 2,000-row chunks with a `setImmediate` between them (keeps main responsive, makes cancel and
  progress work). Failures → `export_failed` with a friendly message; destination untouched. Last export folder is kept in
  memory; `exports:reveal` only accepts paths written by this process.
- `renderer/` — `startExports()` (called by the app shell) registers the Export toolbar item, subscribes to progress and
  mounts a small toast stack (`ToastHost`). `ExportMenu`, `CsvOptionsDialog` (options remembered for the session in
  `exportsStore`), `actions.ts`. "Copy selected cells / with headers" call `ctx.copy(mode)` from the results toolbar
  context (the visible grid's copy).
- **Row order**: exports write the stored result set in the server's order. A local sort, find or selection in the grid is
  a view and never changes what is exported (copy, by contrast, copies the grid as shown, sorted order included).
- CSV: RFC 4180, UTF-8 BOM option, embedded newlines; prevent formula injection (`=`, `+`, `-`, `@`, tab, CR prefixes).
- XLSX: one worksheet per result set; preserve precision (strings for decimals/bigints).
- Verify: `tests/integration/exports.test.ts` reading files back; cancelled/failed exports leave no partial file.

## Writers (main only, `main/`)
Pure Node modules that `ExportService` calls; no electron imports. Rows are `CellValue[][]` or an
`AsyncIterable<CellValue[][]>` (chunks). Both write to a sibling temp file and rename on success; abort
(`AbortSignal`, throws an `AbortError`) or failure deletes the temp file and never touches an existing destination.

```ts
writeCsv(filePath, { columns: ColumnInfo[], rows: RowSource }, options: CsvOptions,
         onProgress?: (p: { rowsWritten: number }) => void, signal?: AbortSignal): Promise<{ rowsWritten; bytes }>
// CsvOptions: delimiter ',' ';' '\t' '|'; includeHeaders; bom; nullAs = ''; lineEnding = '\r\n'; formulaProtection = true

writeXlsx(filePath, sheets: Array<{ name; columns; rows; truncated? }>, onProgress?, signal?)
  : Promise<{ rowsWritten; bytes; sheetNames; truncatedSheets; truncatedCells }>
```

- CSV: RFC 4180 quoting; NULL -> `nullAs`; bit -> `1`/`0`. Formula protection prefixes `'` to *string* cells (and
  headers) starting with `= + - @ TAB CR` **only in non-numeric columns**, so decimals like `"-1.5"` stay intact.
- XLSX: int/smallint/tinyint/real/float -> number; bigint/decimal/numeric/money -> number if <= 15 significant
  digits and no non-zero digit beyond 15 decimal places, else exact text; bit -> boolean; dates/times, GUIDs, binary
  (`0x..`) -> text as delivered; NULL -> empty. Strings are inline strings (never formulas); control characters are
  kept with the OOXML `_xHHHH_` escape (a literal `_xHHHH_` gets `_x005F_`), so Excel shows the original text. Bold frozen header, autofilter, sampled column widths (8-60), safe unique sheet
  names (<= 31 chars, no `[]:*?/\`, not `History`, ` (2)` dedupe). Over 1,048,576 rows (incl. header) or 16,384
  columns the export is refused with an explanatory error (use CSV). Cells over 32,767 chars are truncated and counted.

## Verify
- `corepack pnpm exec vitest run --project integration tests/integration/exports.test.ts` (real execution → files read back).
- `corepack pnpm test:e2e:only tests/e2e/exports.spec.ts` (stubbed save dialog; writes `artifacts/verification/exports-perf.json`).
