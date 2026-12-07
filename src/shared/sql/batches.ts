/**
 * SSMS-style `GO` batch splitter. Isomorphic and pure.
 *
 * Semantics (see docs/decisions/0007-go-batches.md):
 * - `GO` is a client-side separator, recognised only on a line of its own: optional surrounding whitespace,
 *   case-insensitive, optionally followed by a repeat count (`GO 5`) and/or a trailing `-- comment` or
 *   `/* comment *\/`.
 * - It is never recognised while inside a '...' string (incl. N'..', '' escapes, multi-line), a "..."
 *   identifier, a [..] identifier (]] escape), a `--` comment, or a (nesting) block comment.
 * - Repeat count must be an integer in 1..MAX_GO_REPEAT. `GO 0`, `GO -1`, `GO abc`, `GO 5 extra`,
 *   `GO;` and counts above the maximum are rejected with an error and the 1-based line.
 * - Batches containing only whitespace/comments are dropped. Batch `text` keeps its original line endings and
 *   begins at the line after the preceding GO, so server line N maps to `startLine + N - 1`.
 * - `GO` with a count N that follows an empty batch is dropped (nothing to repeat).
 */

export const MAX_GO_REPEAT = 10_000;

export interface SqlBatch {
  text: string;
  /** 1-based line in the input where `text` begins. */
  startLine: number;
  startOffset: number;
  repeat: number;
}

export type SplitBatchesResult = { batches: SqlBatch[] } | { error: { message: string; line: number } };

type State =
  { kind: 'normal' } | { kind: 'str' } | { kind: 'dq' } | { kind: 'bracket' } | { kind: 'block'; depth: number };

type GoParse = { ok: true; repeat: number } | { ok: false; message: string } | null;

const GO_START = /^[ \t\f\v]*go(?![A-Za-z0-9_@#$])/i;

/** Returns null when the line is not a GO line at all. */
function parseGoLine(line: string): GoParse {
  const m = GO_START.exec(line);
  if (!m) return null;
  let rest = line.slice(m[0].length).trim();
  // Drop trailing comments.
  for (;;) {
    if (rest.startsWith('--')) {
      rest = '';
    } else if (rest.startsWith('/*')) {
      const end = rest.indexOf('*/', 2);
      if (end < 0) return { ok: false, message: 'Incorrect syntax was encountered while parsing GO.' };
      rest = rest.slice(end + 2).trim();
    } else break;
  }
  if (rest === '') return { ok: true, repeat: 1 };
  // Count may be followed by a comment.
  const cm = /^(\S+?)(?=\s|--|\/\*|$)/.exec(rest);
  const token = cm?.[1] ?? rest;
  if (!/^\d+$/.test(token)) {
    return {
      ok: false,
      message: `Incorrect syntax was encountered while parsing GO: unexpected '${token.slice(0, 20)}'. Expected a repeat count.`,
    };
  }
  const after = rest.slice(token.length).trim();
  if (after !== '' && !after.startsWith('--') && !after.startsWith('/*')) {
    return {
      ok: false,
      message: `Incorrect syntax was encountered while parsing GO: unexpected text after the repeat count.`,
    };
  }
  const n = Number(token);
  if (n < 1 || n > MAX_GO_REPEAT) {
    return { ok: false, message: `GO repeat count must be between 1 and ${MAX_GO_REPEAT}.` };
  }
  return { ok: true, repeat: n };
}

/** Advance the lexical state across one line (no line terminator). Sets `code` when real code is seen. */
function scanLine(line: string, state: State, mark: () => void): State {
  let s = state;
  let i = 0;
  while (i < line.length) {
    const c = line[i]!;
    const next = line[i + 1];
    switch (s.kind) {
      case 'normal':
        if (c === '-' && next === '-') return s;
        if (c === '/' && next === '*') {
          s = { kind: 'block', depth: 1 };
          i += 2;
          continue;
        }
        if (c === "'") s = { kind: 'str' };
        else if (c === '"') s = { kind: 'dq' };
        else if (c === '[') s = { kind: 'bracket' };
        if (c !== ' ' && c !== '\t' && c !== '\f' && c !== '\v') mark();
        break;
      case 'str':
      case 'dq':
      case 'bracket': {
        const close = s.kind === 'str' ? "'" : s.kind === 'dq' ? '"' : ']';
        if (c === close) {
          if (next === close) i++;
          else s = { kind: 'normal' };
        }
        break;
      }
      case 'block':
        if (c === '/' && next === '*') {
          s = { kind: 'block', depth: s.depth + 1 };
          i += 2;
          continue;
        }
        if (c === '*' && next === '/') {
          s = s.depth === 1 ? { kind: 'normal' } : { kind: 'block', depth: s.depth - 1 };
          i += 2;
          continue;
        }
        break;
    }
    i++;
  }
  return s;
}

export function splitBatches(sql: string): SplitBatchesResult {
  const batches: SqlBatch[] = [];
  let state: State = { kind: 'normal' };
  let batchStartOffset = 0;
  let batchStartLine = 1;
  let hasCode = false;

  let offset = 0;
  let lineNo = 0;
  while (offset <= sql.length) {
    lineNo++;
    let end = sql.indexOf('\n', offset);
    const hasNewline = end >= 0;
    if (!hasNewline) end = sql.length;
    const lineEnd = hasNewline && end > offset && sql[end - 1] === '\r' ? end - 1 : end;
    const line = sql.slice(offset, lineEnd);
    const nextOffset = hasNewline ? end + 1 : sql.length + 1;

    const go = state.kind === 'normal' ? parseGoLine(line) : null;
    if (go) {
      if (!go.ok) return { error: { message: go.message, line: lineNo } };
      if (hasCode) {
        batches.push({
          text: sql.slice(batchStartOffset, offset),
          startLine: batchStartLine,
          startOffset: batchStartOffset,
          repeat: go.repeat,
        });
      }
      hasCode = false;
      batchStartOffset = nextOffset;
      batchStartLine = lineNo + 1;
    } else {
      state = scanLine(line, state, () => {
        hasCode = true;
      });
    }
    offset = nextOffset;
  }

  if (hasCode) {
    batches.push({
      text: sql.slice(batchStartOffset),
      startLine: batchStartLine,
      startOffset: batchStartOffset,
      repeat: 1,
    });
  }
  return { batches };
}
