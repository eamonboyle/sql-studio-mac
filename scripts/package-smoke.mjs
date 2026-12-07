#!/usr/bin/env node
/**
 * Smoke test for the locally packaged macOS app (run `corepack pnpm package:mac` first):
 *   node scripts/package-smoke.mjs
 *
 * Inspects release/<version>/mac-arm64/SQL Studio.app (signature, architecture, size, .dmg), launches the
 * packaged binary with the default userData dir (SQLSTUDIO_USER_DATA_DIR is ignored in packaged builds),
 * waits for the main log to show 'app.start', checks the process stays alive, counts windows through System
 * Events when accessibility allows it, then quits it gracefully. A userData dir that did not exist before is
 * removed afterwards. Writes artifacts/verification/acceptance/package.json. It never touches Gatekeeper or
 * quarantine attributes; if macOS blocks the launch that is recorded as the result.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const productName = pkg.productName;
const releaseDir = join(root, 'release', pkg.version);
const appPath = join(releaseDir, 'mac-arm64', `${productName}.app`);
const binary = join(appPath, 'Contents/MacOS', productName);
const userData = join(homedir(), 'Library/Application Support', productName);
const outFile = join(root, 'artifacts/verification/acceptance/package.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args, timeout = 10_000) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  return { ok: r.status === 0, out: r.error ? `${out} ${r.error.message}`.trim() : out };
};
const dirSize = (path) => {
  let total = 0;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const p = join(path, entry.name);
    total += entry.isDirectory() ? dirSize(p) : entry.isFile() ? statSync(p).size : 0;
  }
  return total;
};

const result = { generatedAt: new Date().toISOString(), version: pkg.version, checks: {}, launch: {}, notes: [] };

if (!existsSync(binary)) {
  result.error = `Packaged app not found at ${appPath}. Run corepack pnpm package:mac first.`;
  await mkdir(join(outFile, '..'), { recursive: true });
  await writeFile(outFile, JSON.stringify(result, null, 2));
  console.error(result.error);
  process.exit(1);
}

/** Entitlement keys of the signed app (not the source plist). */
const signedEntitlements = (path) => {
  const xml = spawnSync('codesign', ['-d', '--entitlements', '-', '--xml', path], { encoding: 'utf8' }).stdout;
  const json = spawnSync('plutil', ['-convert', 'json', '-o', '-', '-'], { input: xml, encoding: 'utf8' }).stdout;
  return Object.keys(JSON.parse(json || '{}'));
};

const dmg = readdirSync(releaseDir).find((f) => f.endsWith('.dmg'));
const sign = run('codesign', ['-dv', appPath]);
const signText = sign.out;
result.checks = {
  app: appPath.replace(`${root}/`, ''),
  dmg: dmg ? { file: `release/${pkg.version}/${dmg}`, bytes: statSync(join(releaseDir, dmg)).size } : null,
  appBytes: dirSize(appPath),
  architecture: run('file', ['-b', binary]).out,
  signature: {
    adhoc: /Signature=adhoc/.test(signText),
    identifier: /Identifier=(.+)/.exec(signText)?.[1] ?? null,
    teamIdentifier: /TeamIdentifier=(.+)/.exec(signText)?.[1] ?? null,
    verifyDeepStrict: run('codesign', ['--verify', '--deep', '--strict', appPath]).ok,
    // Hardened runtime (flags contain 'runtime') makes dyld ignore DYLD_INSERT_LIBRARIES (ADR 0006).
    hardenedRuntime: /flags=0x[0-9a-f]+\([^)]*\bruntime\b/.test(signText),
    entitlements: signedEntitlements(appPath),
  },
  gatekeeperAssessment: run('spctl', ['--assess', '--type', 'execute', appPath]).out || 'accepted',
  dmgChecksum: dmg
    ? (run('hdiutil', ['verify', join(releaseDir, dmg)], 60_000)
        .out.split('\n')
        .pop() ?? '')
    : null,
};
result.notes.push('Ad-hoc signed, not notarised: other Macs need right-click > Open. Gatekeeper was not bypassed.');

const hadUserData = existsSync(userData);
const logFile = join(userData, 'logs/main.log');
const logSizeBefore = existsSync(logFile) ? statSync(logFile).size : 0;
const started = Date.now();
const child = spawn(binary, [], { stdio: 'ignore', env: { PATH: process.env.PATH, HOME: process.env.HOME } });
let exit;
child.on('exit', (code, signal) => (exit = { code, signal, afterMs: Date.now() - started }));
child.on('error', (e) => (exit = { error: e.message }));

let startLogged = false;
for (let i = 0; i < 40 && !exit; i++) {
  await sleep(500);
  if (existsSync(logFile)) {
    const text = readFileSync(logFile, 'utf8').slice(logSizeBefore);
    if (text.includes('app.start')) {
      startLogged = true;
      break;
    }
  }
}
result.launch.appStartLogged = startLogged;
result.launch.logLine = startLogged
  ? (readFileSync(logFile, 'utf8')
      .split('\n')
      .filter((l) => l.includes('app.start'))
      .at(-1) ?? null)
  : null;

await sleep(10_000);
result.launch.aliveAfter10s = !exit;

// CGWindowList needs no Accessibility/Automation permission (window titles would need Screen Recording).
const windows = run(
  'osascript',
  [
    '-l',
    'JavaScript',
    '-e',
    `ObjC.import('CoreGraphics');
     const all = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1, 0)));
     JSON.stringify(all.filter((w) => w.kCGWindowOwnerPID === ${child.pid} && w.kCGWindowLayer === 0)
       .map((w) => ({ width: w.kCGWindowBounds.Width, height: w.kCGWindowBounds.Height })))`,
  ],
  15_000,
);
if (windows.ok) {
  const list = JSON.parse(windows.out);
  result.launch.windows = list;
  result.launch.windowCount = list.length;
} else {
  result.launch.windowCount = null;
  result.launch.windowCountUnavailable = windows.out.slice(0, 300);
}

let quit = 'not-attempted';
if (!exit) {
  const asked = run('osascript', ['-e', `tell application "${productName}" to quit`], 8000);
  quit = asked.ok ? 'osascript-quit' : `osascript-failed: ${asked.out.slice(0, 200)}`;
  for (let i = 0; i < 20 && !exit; i++) await sleep(500);
  if (!exit) {
    quit += '; SIGTERM';
    child.kill('SIGTERM');
    for (let i = 0; i < 10 && !exit; i++) await sleep(500);
  }
}
result.launch.quit = quit;
result.launch.exit = exit ?? 'still running';
result.launch.passed = Boolean(startLogged && result.launch.aliveAfter10s && result.launch.windowCount !== 0);
const { hardenedRuntime, entitlements } = result.checks.signature;
if (!hardenedRuntime || entitlements.includes('com.apple.security.cs.allow-dyld-environment-variables')) {
  result.notes.push('FAILED: the app must be signed with the hardened runtime and must not allow DYLD_* variables.');
  result.launch.passed = false;
}

if (!hadUserData && existsSync(userData)) {
  await rm(userData, { recursive: true, force: true });
  result.launch.userDataRemoved = true;
} else {
  result.launch.userDataRemoved = false;
  result.launch.userDataExistedBefore = hadUserData;
}

await mkdir(join(outFile, '..'), { recursive: true });
await writeFile(outFile, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
process.exit(result.launch.passed ? 0 : 1);
