# 0005 — Keyboard shortcuts, native menu and Monaco

Status: accepted (M1)

**Rules.**
1. Native roles for undo/redo/cut/copy/paste/selectAll, zoom, hide/quit — these must keep working in
   Monaco and inputs. Never replace them with custom handlers.
2. App shortcuts are declared as menu accelerators (discoverability) and emit `menu:command`.
3. On macOS the focused web content sees key events before menu key-equivalents; if the page calls
   `preventDefault()` the menu item does not fire. Monaco does that for every keybinding it handles.
   Therefore, while the editor has focus **Monaco owns**: Cmd+Enter, F5 (both → `runCommand('query.execute','editor')`),
   Cmd+/ (native comment toggle), Cmd+F (native find widget), Cmd+Shift+F (→ `edit.formatSql`).
   When the editor is not focused the menu item fires and the command handler (query-editor owner)
   focuses the editor first if needed.
4. Safety net: `runCommand` drops the same command arriving from the menu and an in-page source (editor,
   keyboard, ui) within 100 ms of each other, once per press, so a double-fire (editor + menu) runs once
   (unit-tested in `commands.test.ts`). Two in-page sources are never one key press, so they are never dropped
   (F6 out of the editor, then F6 again 40 ms later, moves focus twice).
   Menu commands are ignored while a modal dialog is open (accelerators still fire natively), except app zoom:
   Cmd+N/W/Enter in Settings or a prompt must not act on the hidden tabs (`tests/e2e/shell.spec.ts`).
   Verification status: rule 3 is Chromium/Electron's documented macOS behaviour but could not be proven
   by automation (Playwright injects keys into the renderer, bypassing the native menu). The query-editor
   owner must confirm manually in M4 with a real keyboard: Cmd+Enter in the editor runs once.
5. Cmd+B (toggle explorer), Cmd+N/O/S/Shift+S/W, Cmd+, are menu-only; Monaco does not bind them by default
   (Monaco's Cmd+K chords are left alone). Cmd+W closes the *tab*, not the window (window close via the
   red traffic light / Window menu).
6. F5 is a hidden menu item (`visible:false`); macOS still honours its accelerator.

Owners adding shortcuts: add the id to `APP_COMMANDS`, a menu item in `menu.ts` (coordinate), and a
Monaco `addCommand` if the editor would otherwise swallow the key.

## M4 update (query editor)
- Editor-owned keys (Monaco `addCommand` → `runCommand(id,'editor')`): Cmd+Enter, F5, Cmd+. (Stop; overrides Monaco's
  quick fix), Cmd+Shift+F, Alt+Z (word wrap), Cmd+Alt+= / - / 0 (editor font size). Native Monaco: Cmd+F, Cmd+Alt+F
  (replace), Cmd+/ (`--` from the tsql language), Cmd+D / Alt+click (multi-cursor), Cmd+Z / Shift+Cmd+Z.
- Menu-only (Monaco leaves them unhandled): Cmd+N/O/S/Shift+S/W, Cmd+B, Cmd+, and Cmd+Shift+] / [ (next/previous
  tab; Monaco's fold keys on macOS are Cmd+Alt+[ / ]). Cmd+= / Cmd+- remain the native app zoom roles.
- Verified in `tests/e2e/editor.spec.ts`: with the editor focused, every editor-owned key's keydown is
  `defaultPrevented` and every menu-only key is not; one Cmd+Enter / F5 press executes exactly once (server-side
  counter). Playwright cannot press native menu key-equivalents, so the real-keyboard menu path stays a manual check.
- Note: the 100 ms menu/page duplicate guard also drops a *legitimate* menu command within 100 ms of the same command
  from the page (e.g. clicking Run then choosing Query ▸ Execute immediately) — harmless for humans.

## M6 update (Option-key accelerators, zoom, Find)
- **No Option-based menu accelerators.** Alt+Z (word wrap) and Cmd+Alt+= / - / 0 (editor font size) are no longer
  native menu accelerators: a key-equivalent on Option+letter swallows the characters that layout types (Option+Z is
  Omega on a US layout) in every text field. They remain Monaco keybindings (editor-scoped) and the menu items show no
  accelerator. Cmd+Alt+F (Replace) stays: Cmd+Option chords type nothing.
- **App zoom** (Cmd+0 / Cmd+= / Cmd+-) is a menu item sending `view.zoom*`, which steps `settings.appZoom`
  (80/90/100/110/125/150 %); main applies it with `webContents.setZoomFactor`. The native zoom roles are gone so the
  View menu and Settings cannot disagree.
- **Find routing.** `registerCommand(id, handler, when?)` accepts a focus predicate; `edit.find` has the editor handler
  (default) and a results handler scoped to focus inside the results panel. Inside the grid Cmd+F is handled by the grid
  itself (preventDefault, so the menu does not fire); the menu item reaches the focused surface either way.

## Review fixes (keyboard-only core loop)
- **Pane focus.** View ▸ Focus Explorer / Editor / Results on Cmd+1 / Cmd+2 / Cmd+3 and Focus Next / Previous Pane on
  F6 / Shift+F6 (explorer → editor → inspector when open → results). Tab switching stays on Cmd+Shift+] / [, so the
  digit keys were free; Monaco binds none of these. The editor maps F6 / Shift+F6 with `addCommand` (Tab keeps
  inserting indentation), and `listenPaneKeys()` handles the same keys in the page (bubble phase, skipped when
  `defaultPrevented`) so they also work where the menu never sees the key; the duplicate guard drops the double-fire.
- **Context menus from the keyboard.** `ContextMenuTrigger` (`src/shared/ui/context-menu.tsx`) opens on Shift+F10 /
  the context-menu key at the focused element; Chromium on macOS does not synthesise a `contextmenu` event for them.
- **Tab strip** is an ARIA tablist with manual activation: Left/Right/Home/End move a roving tabindex, Enter activates
  and focuses the editor, Space activates, Delete/Backspace close the focused tab, F2 renames; Cmd+W first makes the
  focused tab active so File ▸ Close Tab closes the one the user is on.
- `COMMAND_SHORTCUTS` (`src/app/contracts.ts`) is the single source for menu accelerators and the in-app
  Help ▸ Keyboard Shortcuts dialog. Proven by `tests/e2e/keyboard.spec.ts`.
