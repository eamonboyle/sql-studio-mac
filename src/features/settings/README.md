# settings

Owns application settings (`settings.json`, versioned envelope, atomic writes) and the settings dialog.

- `contracts.ts` — `SettingsSchema` + `DEFAULT_SETTINGS`, `SETTING_LIMITS`, `SettingsPatchSchema` (keys-only, no
  default filling), `mergeSettings`, `migrateSettings` (any older/corrupt data → valid current settings: valid fields
  kept, numbers clamped, unknown keys dropped), `stepZoom`; channels `settings:get`, `settings:update`, event
  `settings:changed`. Current version 2 (v1 → v2: font size 10–24, zoom 0.8–1.5, preview rows capped at 1,000,000).
- `main/index.ts` — loads/saves via `ctx.storage`; applies `nativeTheme.themeSource`, window background and
  `webContents.setZoomFactor(appZoom)` on every change.
- `renderer/` — `useSettingsStore`, `useApplyTheme`, `registerSettingsCommands` (`view.zoomIn/Out/Reset`),
  `SettingsDialog` (sections in `sections/`, controls in `controls.tsx`). Controls apply immediately; number fields
  commit on Enter/blur and clamp. Actions that touch other features are injected by the app shell
  (`privacy={{ clearHistory, forgetAllPasswords, savedPasswordCount }}`), so settings imports no feature renderer.
- Timeout defaults apply to NEW connection profiles only (`emptyForm(settings)` in the connections form).
- Quit confirmation lives in the app shell (`src/app/main/quit.ts`, `src/app/renderer/quit.ts`); it reads
  `restoreUnsavedText` to decide whether dirty tabs matter.
- Verify: `corepack pnpm vitest run --project unit src/features/settings`, `tests/e2e/settings.spec.ts`.
