/**
 * App-level (non-feature) IPC contracts and the command id list shared by the native menu
 * (main) and the renderer command registry. Isomorphic: zod + types only.
 */
import { z } from 'zod';
import { defineEvent, defineInvoke, output, payload } from '@shared/ipc/contract';

export const APP_COMMANDS = [
  'app.settings',
  'file.newQuery',
  'file.open',
  'file.save',
  'file.saveAs',
  'tab.close',
  'tab.next',
  'tab.previous',
  'tab.duplicate',
  'edit.find',
  'edit.replace',
  'edit.toggleComment',
  'edit.formatSql',
  'query.execute',
  'query.cancel',
  'connection.new',
  'view.toggleExplorer',
  'view.toggleHistory',
  'view.maximizeEditor',
  'view.maximizeResults',
  'view.restoreLayout',
  'view.toggleWordWrap',
  'view.editorFontIncrease',
  'view.editorFontDecrease',
  'view.editorFontReset',
  'view.zoomIn',
  'view.zoomOut',
  'view.zoomReset',
  'view.focusExplorer',
  'view.focusEditor',
  'view.focusResults',
  'view.focusNextPane',
  'view.focusPreviousPane',
  'help.keyboardShortcuts',
] as const;

export type AppCommandId = (typeof APP_COMMANDS)[number];

/**
 * Native menu accelerators (Electron syntax). The menu and the in-app Keyboard shortcuts dialog
 * both read this map so they cannot disagree.
 */
export const COMMAND_SHORTCUTS: Readonly<Partial<Record<AppCommandId, string>>> = Object.freeze({
  'app.settings': 'CmdOrCtrl+,',
  'file.newQuery': 'CmdOrCtrl+N',
  'file.open': 'CmdOrCtrl+O',
  'file.save': 'CmdOrCtrl+S',
  'file.saveAs': 'CmdOrCtrl+Shift+S',
  'tab.next': 'CmdOrCtrl+Shift+]',
  'tab.previous': 'CmdOrCtrl+Shift+[',
  'tab.close': 'CmdOrCtrl+W',
  'edit.find': 'CmdOrCtrl+F',
  'edit.replace': 'CmdOrCtrl+Alt+F',
  'edit.toggleComment': 'CmdOrCtrl+/',
  'edit.formatSql': 'CmdOrCtrl+Shift+F',
  'query.execute': 'CmdOrCtrl+Enter',
  'query.cancel': 'CmdOrCtrl+.',
  'view.toggleExplorer': 'CmdOrCtrl+B',
  'view.toggleHistory': 'CmdOrCtrl+Y',
  'view.focusExplorer': 'CmdOrCtrl+1',
  'view.focusEditor': 'CmdOrCtrl+2',
  'view.focusResults': 'CmdOrCtrl+3',
  'view.focusNextPane': 'F6',
  'view.focusPreviousPane': 'Shift+F6',
  'view.zoomReset': 'CmdOrCtrl+0',
  'view.zoomIn': 'CmdOrCtrl+=',
  'view.zoomOut': 'CmdOrCtrl+-',
});

export interface MenuCommand {
  command: AppCommandId;
}

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
  isDev: boolean;
  isE2E: boolean;
  electron: string;
  chrome: string;
  node: string;
}

/** Main asks the renderer whether the window may close/quit (unsaved tabs, open transactions). */
export interface QuitRequest {
  requestId: string;
}

/** 'pending' = the confirmation dialog is showing, so main stops its no-response timer. */
export const QuitDecisionSchema = z.object({
  requestId: z.string().min(1).max(100),
  decision: z.enum(['quit', 'cancel', 'pending']),
});

/** Native menu item clicked -> renderer runs the command. */
export const menuCommand = defineEvent('menu:command', payload<MenuCommand>());

export const appInfo = defineInvoke('app:info', z.undefined(), output<AppInfo>());

export const appQuitRequested = defineEvent('app:quitRequested', payload<QuitRequest>());

export const appQuitDecision = defineInvoke('app:quitDecision', QuitDecisionSchema, output<null>());
