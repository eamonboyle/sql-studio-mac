# Security review (V1)

Independent review of the whole repository before release. Both findings were fixed and covered by tests.

| # | Severity | Finding | Fix |
|---|---|---|---|
| S1 | Medium (8/10) | A saved password could be reused after a profile's transport security was weakened. `encrypt` and `trustServerCertificate` were not part of the "same target" check, so a compromised renderer could set `encrypt: false` or trust any certificate and still connect, or test, with the saved password. That would expose the LOGIN7 password, which is only obfuscated, to a network attacker. | Weakening TLS (encrypt on→off, or trust certificate off→on) now counts as a target change: `save` drops the saved password unless a new one is typed, and `test` returns `password_required`. Making TLS stricter keeps the password. Unit tests cover both. |
| S2 | Medium (8/10) | The packaged app was ad-hoc signed without hardened runtime, so `DYLD_INSERT_LIBRARIES` injection could run code inside the trusted process and decrypt safeStorage credentials. | `hardenedRuntime: true` with an entitlements plist (`allow-jit`, `allow-unsigned-executable-memory`, `disable-library-validation`; the last one is required because Electron frameworks signed ad hoc fail to load without it). Never `allow-dyld-environment-variables`. `codesign -dv` shows `flags=0x10002(adhoc,runtime)`, and the package smoke test fails if the runtime flag is missing. |

## Controls verified
- Window: contextIsolation, sandbox (plus `app.enableSandbox()`), nodeIntegration off everywhere, webSecurity on, no webview, no drag-drop navigation, devtools only when unpackaged.
- Navigation and redirects are limited to the app origin; `window.open` is always denied; external links must be https with no userinfo.
- Permission handlers allow only `clipboard-sanitized-write`.
- Strict CSP: `default-src 'none'`, `script-src 'self'`, workers from `'self'`/`blob:`, inline styles only (Monaco needs them).
- No `innerHTML`, `eval` or trusted Monaco markdown; database values, object names and files are rendered through React escaping.
- Preload exposes only frozen `invoke`/`on`/`platform` over an allowlist; `ipcRenderer` and event objects are never passed to the renderer.
- IPC router validates the sender (webContents id, top frame, exact app URL), parses every input with zod, and returns generic errors with no stack traces.
- Credentials are stored only as safeStorage ciphertext, with no plaintext fallback, and never appear in IPC outputs; a password is tied to its server and login; duplicating a profile copies ciphertext only.
- SQL: identifiers are bracket-quoted with `]]` escaping; catalog queries use parameters; LIKE wildcards are escaped.
- Files: open and save only for paths the user chose in native dialogs; atomic writes; export reveal limited to files written this session.
- Exports: CSV formula protection for text and header cells; XLSX never writes formulas.
- Storage: no absolute paths or `..`; files 0600, directories 0700; logs redact secrets and omit SQL and row data.
- Test-only switches are ignored in packaged builds. Fuses: runAsNode, NODE_OPTIONS and `--inspect` off; asar integrity and onlyLoadAppFromAsar on.
- tedious patch: decoders are bounds-checked and the patch is pinned by hash.

## Residual risk
Ad-hoc signing with no notarisation, so Gatekeeper rejects the build until it's signed with a Developer ID. `disable-library-validation` is required for ad-hoc framework loading.
