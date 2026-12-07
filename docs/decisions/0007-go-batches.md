# 0007 — GO batch splitting

Status: accepted

`GO` is not T-SQL; it is a client separator. `splitBatches` (`src/shared/sql/batches.ts`) follows SSMS/sqlcmd:

- Recognised only when alone on a line: optional whitespace, case-insensitive, optional repeat count
  (`GO 5`), optional trailing `-- comment` or `/* comment */`.
- Never recognised inside `'strings'` (`''` escapes, `N'..'`, multi-line), `"identifiers"`, `[identifiers]`
  (`]]` escape, multi-line), `--` comments, or block comments (which **nest** in T-SQL).
- Repeat count: integer 1..10,000. `GO 0`, `GO -1`, `GO abc`, `GO 5 extra`, `GO 1.5` and over-max are
  rejected with `{ message, line }` before anything runs (a batch run 0 times or an unparsable line would
  silently skip work).
- `GO;` is rejected: SSMS reports a parse error for `GO;` (the terminator is not part of the command), so we
  surface it instead of guessing. A line like `GOTO x` is plain text.
- Batches containing only whitespace/comments are dropped. Each batch's text begins on the line after the
  previous `GO` and keeps original line endings, so `editorLine = selectionStartLine + startLine - 1 +
  serverLine - 1` (`mapErrorLine`).
- Unterminated strings/comments are not errors here; the server reports them for that batch.
