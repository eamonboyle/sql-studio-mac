# Product (V1)

**SQL Studio** is a fast, secure, macOS-first desktop client for Microsoft SQL Server, for backend engineers moving off
SSMS. Daily use, 4-8 h/day. Primary job: write SQL against the _right_ server and database and read results fast.

Principles: SQL Server only; local-first (no backend, accounts, telemetry, AI or cloud); compact, professional,
keyboard-driven; secure by default; predictable for SSMS users; simple features done well.

## V1 scope

1. **Foundation**: shell, security boundaries, themes, menus, verification commands.
2. **Connectivity**: profiles (SQL and NTLM auth, encrypt, trust certificate, timeouts, environment tag),
   `safeStorage` passwords, test/connect/disconnect, multiple servers.
3. **Explorer**: lazy tree (databases, tables, views, procedures, functions), search, context menus, schema inspector
   (columns, keys, indexes, definitions).
4. **Query workspace**: Monaco T-SQL, tabs with their own connection/database/session, `GO` batches, run selection,
   cancel, messages and errors with line mapping, production confirmation.
5. **Results and exports**: streamed, virtualised grid, multiple result sets, preview limits, copy to Excel,
   CSV/XLSX export (formula-injection safe).
6. **Daily use**: SQL file open/save, opt-in history, settings, shortcuts, workspace persistence, autocomplete.
7. **Release**: reviews, acceptance run, local macOS package (ad-hoc signed, hardened runtime).

Privacy: result sets and unsaved SQL text are not persisted without consent; history is opt-in; production profiles
are never reconnected silently.

## Out of scope for V1

Other engines (PostgreSQL, MySQL, SQLite), migration tools, visual query builders and table designers, ER diagrams,
schema or data comparison, execution plan visualisation, Profiler, Agent, backup/restore, user and role management,
replication, AI query generation or chat, cloud sync, team collaboration, plugin marketplaces, inline result-grid
editing, automatic updates, Microsoft Entra authentication, licensing systems, Windows packaging.

## Known limitations

- Rows beyond the preview limit (default 10,000 per result set) are counted but not stored; exports cover the stored
  rows only (disclosed in the UI). Memory budgets (256 MB per execution, 1 GB overall) truncate earlier on huge results.
- Results are kept in memory (main and renderer) for each tab's latest execution only; there is no disk cache.
- Previews above ~1.3M loaded rows exceed Chromium's maximum scroll height (the setting allows up to 1M).
- SQL and NTLM only. NTLM is implemented through tedious but has not been verified against a domain.
- Sorting and find in the grid work on loaded rows only.
- The package is ad-hoc signed and not notarised, so Gatekeeper needs right-click > Open. Arm64 only.
- Playwright cannot drive the packaged app (fuses disable the automation hooks), so the UI walkthrough runs against
  the same build in `out/` and the packaged app is smoke-tested for launch (see `docs/verification.md`).
- e2e runs use a mock keychain, so the Keychain integration of `safeStorage` is exercised only by the encrypt/decrypt
  path, not the real Keychain UI.
- Explorer expansion and selection are not restored on relaunch. One window only.
- The `tedious` driver is patched for exact decimal/money/datetimeoffset values (ADR 0009); every driver upgrade needs
  the patch re-created.

## Recommended V2 priorities

1. **Notarised, Developer ID signed builds** and a DMG that opens without Gatekeeper workarounds; then auto-update.
2. **Microsoft Entra authentication** (interactive, service principal, managed identity) and verified Windows
   Integrated/NTLM.
3. **Disk-backed result cache** so results above the preview limit can be scrolled, sorted, found and exported in full.
4. **Execution plans** (actual/estimated, text and graphical) and query statistics.
5. **Inline editing** of simple table results with explicit, previewed transactions.
6. **Schema compare** and script generation for whole objects.
7. **Explorer state persistence**, pinned/favourite objects, and per-connection default databases.
8. **Multi-window** and tab tear-off; snippets; saved query folders.
9. **Packaged-app UI automation** (a test build with a signed automation hook) to run the acceptance walkthrough
   against the shipped binary.
10. Richer autocomplete (column lists for `SELECT *`, cross-database, foreign-key join suggestions).
