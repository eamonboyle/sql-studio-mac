# CLAUDE.md

Read **AGENTS.md** first — it is the canonical guide (repo map, boundaries, IPC rules, SQL Server safety,
commands, definition of done).

Essentials:
- pnpm is not global: run `corepack pnpm <script>`.
- Work inside your feature folder `src/features/<f>/`; contracts are isomorphic, `main/` is privileged,
  `renderer/` never imports main/electron/node.
- New IPC channel = contract in `contracts.ts` + entry in `src/shared/ipc/channels.ts` + `ctx.handle()` in `main/`.
- Tests touch only `sqlstudio_test*` databases. Never print or commit `.env.test.local`. Never auto-retry user SQL.
- Default verification: `corepack pnpm verify:changed`.
