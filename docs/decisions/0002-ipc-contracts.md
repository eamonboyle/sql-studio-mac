# 0002 — Typed IPC contracts with a frozen preload allowlist

Status: accepted (M1)

**Decision.**
- Contracts live in each feature's isomorphic `contracts.ts`:
  `defineInvoke(channel, zodInput, output<T>())` / `defineEvent(channel, payload<T>())`.
- Channel names must appear in `src/shared/ipc/channels.ts` (typed union → compile error otherwise;
  `channels.test.ts` checks list ↔ contracts both ways). The preload builds `Set`s from that frozen list;
  it never exposes `ipcRenderer` and carries no zod (sandbox + size).
- Main: `ctx.handle(contract, handler)` validates the sender (registered window, top frame, app origin:
  dev-server origin in dev, our `index.html` file URL in production), parses input with zod and returns
  an `{ok, value} | {ok:false, error: AppError}` envelope. Only `IpcError`s are surfaced; anything else
  becomes `{code:'internal'}`.
- Renderer: `ipc.invoke(contract, input)` unwraps the envelope and throws `IpcClientError`.
- Events (main→renderer) are typed but not re-validated.

**Why an envelope instead of throwing across IPC?** Electron serialises thrown errors as
`Error invoking remote method '<ch>': <message>` and drops custom fields; the envelope keeps
`code/kind/number/line` intact and guarantees no stack trace reaches the renderer.

**Alternatives rejected.** Generating the allowlist with a build step (more moving parts for little
benefit); passing zod into the preload (not sandbox-friendly, duplicates main validation).
