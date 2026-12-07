# workspace

Owns workspace persistence: layout and open query tabs (workspace.json).

- `contracts.ts` — `WorkspaceLayout`, `LAYOUT_LIMITS`, channels `workspace:getLayout` / `workspace:setLayout`;
  `WorkspaceTabs` / `TABS_LIMITS` (≤100 tabs, ≤2 M chars text per tab), `workspace:getTabs` / `workspace:setTabs`
  (written by query-editor's `renderer/persistence.ts`).
- `main/index.ts` — `workspace.json` (sections keyed by name: `{ layout, tabs }`) via `ctx.storage`.
- `renderer/layoutStore.ts` — `useLayoutStore` (explorer width/collapse, editor ratio, maximised pane); debounced (400 ms) saves.
- Unsaved SQL text is persisted only when `settings.restoreUnsavedText` is true; tab metadata (title, file path,
  connection context, order, active tab, word wrap) always. Restoring never connects.
- Verify: `tests/e2e/shell.spec.ts` (layout survives relaunch), `tests/e2e/editor.spec.ts` (tabs + opt-in text).
