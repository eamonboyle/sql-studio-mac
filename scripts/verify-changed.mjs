#!/usr/bin/env node
/**
 * Fast, scoped verification for the files you changed.
 *
 *   node scripts/verify-changed.mjs [--base <ref>]      (or env VERIFY_BASE=<ref>)
 *
 * Changed files = committed changes since the base + uncommitted + untracked (ignored files excluded).
 * Base: --base / VERIFY_BASE; else `git merge-base HEAD main` on a branch other than main;
 *       on main, the HEAD commit itself (`HEAD~1`), so a just-made commit is still verified.
 *
 * Checks: prettier --check on changed files; eslint on changed code; full typecheck;
 * `vitest related` for changed sources. If a config file changed (package.json, lockfile, workspace file,
 * tsconfig*, eslint/vitest/electron-vite config, patches/**, *.css) it runs full lint + typecheck + all unit tests.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    .split('\n')
    .filter(Boolean);
const tryGit = (...args) => {
  try {
    return git(...args);
  } catch {
    return null;
  }
};

const argIdx = process.argv.indexOf('--base');
const explicit = (argIdx > -1 ? process.argv[argIdx + 1] : undefined) ?? process.env.VERIFY_BASE;

function resolveBase() {
  if (explicit) return explicit;
  const branch = tryGit('rev-parse', '--abbrev-ref', 'HEAD')?.[0];
  if (branch && branch !== 'main' && branch !== 'HEAD') {
    const mb = tryGit('merge-base', 'HEAD', 'main')?.[0];
    if (mb) return mb;
  }
  return tryGit('rev-parse', '--verify', '-q', 'HEAD~1') ? 'HEAD~1' : null;
}

const base = resolveBase();
const committed = base ? (tryGit('diff', '--name-only', '--diff-filter=d', base, 'HEAD') ?? []) : [];
const working = tryGit('diff', '--name-only', '--diff-filter=d', 'HEAD') ?? [];
const untracked = tryGit('ls-files', '--others', '--exclude-standard') ?? [];
const changed = [...new Set([...committed, ...working, ...untracked])].filter((f) => existsSync(f));

const isConfig = (f) =>
  /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/.test(f) ||
  /(^|\/)tsconfig[^/]*\.json$/.test(f) ||
  /(^|\/)(eslint\.config|vitest\.config|electron\.vite\.config)\.[cm]?[jt]s$/.test(f) ||
  f.startsWith('patches/') ||
  f.endsWith('.css');

const code = changed.filter(
  (f) => /\.(ts|tsx|js|mjs)$/.test(f) && !f.startsWith('scripts/db/') && !f.startsWith('tests/fixtures/'),
);
const sources = code.filter((f) => f.startsWith('src/') || f.startsWith('tests/lint/'));
const fullRun = changed.some(isConfig);
const formattable = changed.filter(
  (f) =>
    /\.(ts|tsx|js|mjs|json|css|html|yml|yaml)$/.test(f) &&
    !f.startsWith('artifacts/') &&
    !f.startsWith('patches/') &&
    f !== 'pnpm-lock.yaml',
);

if (changed.length === 0) {
  console.log(`verify:changed - nothing changed since ${base ?? 'the start'}.`);
  process.exit(0);
}

console.log(
  `verify:changed - ${changed.length} changed file(s) vs ${base ?? 'working tree'}${fullRun ? ' (config changed: full run)' : ''}`,
);
const run = (label, cmd, args) => {
  console.log(`\n▶ ${label}`);
  const res = spawnSync(cmd, args, { stdio: 'inherit' });
  if (res.status !== 0) {
    console.error(`\n✖ ${label} failed`);
    process.exit(res.status ?? 1);
  }
};

const bin = (name) => `node_modules/.bin/${name}`;
if (formattable.length > 0)
  run('prettier --check (changed files)', bin('prettier'), ['--check', '--ignore-unknown', ...formattable]);
if (fullRun) run('eslint (all)', bin('eslint'), ['--max-warnings=0', '.']);
else if (code.length > 0)
  run('eslint (changed files)', bin('eslint'), ['--max-warnings=0', '--no-warn-ignored', ...code]);
if (fullRun || code.length > 0) {
  run('typecheck', bin('tsc'), ['--noEmit', '-p', 'tsconfig.node.json']);
  run('typecheck (web)', bin('tsc'), ['--noEmit', '-p', 'tsconfig.web.json']);
  run('typecheck (e2e)', bin('tsc'), ['--noEmit', '-p', 'tsconfig.e2e.json']);
}
if (fullRun) run('vitest (all unit)', bin('vitest'), ['run', '--project', 'unit']);
else if (sources.length > 0)
  run('vitest related', bin('vitest'), ['related', '--run', '--project', 'unit', '--passWithNoTests', ...sources]);
console.log('\n✔ verify:changed passed');
