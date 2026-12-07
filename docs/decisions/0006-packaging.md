# 0006 — Local unsigned macOS packaging

Status: accepted (M1)

`corepack pnpm package:mac` builds `release/<version>/mac-arm64/SQL Studio.app` and
`SQL Studio-<version>-arm64.dmg` with electron-builder (`identity: null`, no notarisation, arm64 only,
`publish: null`). Electron fuses harden the binary (no RunAsNode, NODE_OPTIONS, --inspect; asar integrity;
app only from asar).

**Hardened runtime.** The app (and its helpers/frameworks) is signed ad-hoc **with the hardened runtime**, so dyld
ignores `DYLD_INSERT_LIBRARIES`/`DYLD_*` and no library can be injected into the process that decrypts safeStorage
secrets. `build/entitlements.mac.plist` (also used for helpers) holds only the exceptions Electron needs:
`allow-jit`, `allow-unsigned-executable-memory`, and `disable-library-validation` — the last only because an ad-hoc
signature has no Team ID, so dyld otherwise refuses the separately signed Electron Framework ("different Team IDs");
drop it once a Developer ID signs the app. `allow-dyld-environment-variables` must never be added.
`scripts/package-smoke.mjs` fails if the signed app lacks the `runtime` flag or allows DYLD variables. Verified:
`codesign -dv` shows `flags=0x10002(adhoc,runtime)`; launching with `DYLD_INSERT_LIBRARIES=/nonexistent.dylib` runs
normally (an unhardened binary aborts with "inserted dylib … could not be loaded").

**Limitation.** Without a Developer ID certificate the app is unsigned (ad-hoc), so Gatekeeper requires
right-click → Open on first launch on other machines. We do not bypass macOS protections. No app icon yet
(icon added in M7: `build/icon.svg` rendered to `build/icon.icns` by `scripts/build-icon.mjs`).
