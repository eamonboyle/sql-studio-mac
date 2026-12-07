/**
 * Native application menu. Items that map to app commands send 'menu:command' to the renderer,
 * which dispatches through src/app/renderer/commands.ts.
 *
 * Accelerator policy (see docs/decisions/0005-shortcuts-and-monaco.md):
 * - Clipboard/undo/select-all use native roles so Monaco and inputs keep working.
 * - Editor shortcuts that Monaco also binds (Cmd+Enter, F5, Cmd+., Cmd+/, Cmd+F, Cmd+Alt+F,
 *   Cmd+Shift+F) are listed here for discoverability. When Monaco has focus it handles the key and
 *   calls preventDefault, so the menu accelerator does not fire; elsewhere the menu fires. The
 *   renderer registry also drops a duplicate of the same command within 100 ms as a safety net.
 * - Option-key accelerators (Alt+Z word wrap, Cmd+Alt+=/-/0 editor font size) are deliberately NOT
 *   menu accelerators: a menu key-equivalent on Option+letter swallows the characters that
 *   layout types (e.g. Option+Z = Ω) in every text field. They live only as Monaco keybindings.
 * - Pane focus (Cmd+1/2/3, F6/Shift+F6): Monaco binds none of these; the editor also maps F6/Shift+F6
 *   to the same commands so they work while it has focus.
 * - App zoom (Cmd+0/=/-) is a menu item that updates settings.appZoom, not a native zoom role, so
 *   the View menu and the Settings dialog can never disagree.
 */
import { app, Menu, type MenuItemConstructorOptions } from 'electron';
import { COMMAND_SHORTCUTS, menuCommand, type AppCommandId } from '@app/contracts';
import type { EmitFn } from '@shared/ipc/main/router';

export function buildMenu(options: { emit: EmitFn; isDev: boolean }): Menu {
  const send = (command: AppCommandId) => () => options.emit(menuCommand, { command });
  const item = (label: string, command: AppCommandId): MenuItemConstructorOptions => ({
    label,
    accelerator: COMMAND_SHORTCUTS[command],
    click: send(command),
  });
  const isMac = process.platform === 'darwin';
  const name = app.getName();

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? ([
          {
            label: name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              item('Settings…', 'app.settings'),
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ] satisfies MenuItemConstructorOptions[])
      : []),
    {
      label: 'File',
      submenu: [
        item('New Query', 'file.newQuery'),
        item('Open…', 'file.open'),
        { type: 'separator' },
        item('Save', 'file.save'),
        item('Save As…', 'file.saveAs'),
        { type: 'separator' },
        { label: 'Duplicate Tab', click: send('tab.duplicate') },
        item('Show Next Tab', 'tab.next'),
        item('Show Previous Tab', 'tab.previous'),
        { type: 'separator' },
        item('Close Tab', 'tab.close'),
        ...(isMac ? [] : ([{ type: 'separator' }, { role: 'quit' }] satisfies MenuItemConstructorOptions[])),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        item('Find', 'edit.find'),
        item('Replace', 'edit.replace'),
        item('Toggle Comment', 'edit.toggleComment'),
        item('Format SQL', 'edit.formatSql'),
      ],
    },
    {
      label: 'Query',
      submenu: [
        item('Execute', 'query.execute'),
        { label: 'Execute (F5)', accelerator: 'F5', click: send('query.execute'), visible: false },
        item('Stop Execution', 'query.cancel'),
        { type: 'separator' },
        { label: 'New Connection…', click: send('connection.new') },
      ],
    },
    {
      label: 'View',
      submenu: [
        item('Toggle Explorer', 'view.toggleExplorer'),
        item('Show Query History', 'view.toggleHistory'),
        { label: 'Maximize Editor', click: send('view.maximizeEditor') },
        { label: 'Maximize Results', click: send('view.maximizeResults') },
        { label: 'Restore Layout', click: send('view.restoreLayout') },
        { type: 'separator' },
        item('Focus Explorer', 'view.focusExplorer'),
        item('Focus Editor', 'view.focusEditor'),
        item('Focus Results', 'view.focusResults'),
        item('Focus Next Pane', 'view.focusNextPane'),
        item('Focus Previous Pane', 'view.focusPreviousPane'),
        { type: 'separator' },
        { label: 'Word Wrap', click: send('view.toggleWordWrap') },
        { label: 'Larger Editor Font', click: send('view.editorFontIncrease') },
        { label: 'Smaller Editor Font', click: send('view.editorFontDecrease') },
        { label: 'Reset Editor Font', click: send('view.editorFontReset') },
        { type: 'separator' },
        item('Actual Size', 'view.zoomReset'),
        item('Zoom In', 'view.zoomIn'),
        item('Zoom Out', 'view.zoomOut'),
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(options.isDev
          ? ([
              { type: 'separator' },
              { role: 'reload' },
              { role: 'toggleDevTools' },
            ] satisfies MenuItemConstructorOptions[])
          : []),
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [{ label: 'Keyboard Shortcuts', click: send('help.keyboardShortcuts') }],
    },
  ];

  return Menu.buildFromTemplate(template);
}
