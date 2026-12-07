# 0003 — JSON files for persistence

Status: accepted (M1)

**Decision.** Persist non-sensitive state as small JSON files in `userData` (`settings.json`,
`workspace.json`, `connections.json`, `history.json`) through `ctx.storage`:
- envelope `{ version, data }`; readers get the stored version for migrations (`parse(data, storedVersion)`);
- atomic writes (tmp file, fsync, rename), serialised per file, mode 0600;
- corrupt files are renamed `*.corrupt-<ts>` and defaults are used; files from a newer app version are
  left untouched.
Passwords are never stored here — only `safeStorage`-encrypted blobs (M2; refuse to save if encryption
is unavailable). No SQLite/ORM: data volumes are small and the brief forbids an unnecessary database.

**Consequences.** History must stay bounded (`settings.historyLimit`). Each feature owns its file name.
