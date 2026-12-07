/** Registers every query-editor app command (menu, toolbar and Monaco keybindings all route here). */
import { registerCommand } from '@app/renderer/commands';
import {
  cancelActiveTab,
  closeActiveTab,
  cycleTab,
  duplicateTab,
  newTab,
  openFile,
  runActiveTab,
  saveActiveTab,
} from './actions';
import { changeEditorFontSize, formatActiveEditor, runEditorAction, toggleWordWrap } from './editorCommands';
import { getActiveTab } from './tabsStore';

export function registerQueryEditorCommands(): () => void {
  const offs = [
    registerCommand('file.newQuery', newTab),
    registerCommand('file.open', openFile),
    registerCommand('file.save', () => saveActiveTab()),
    registerCommand('file.saveAs', () => saveActiveTab({ as: true })),
    registerCommand('tab.close', closeActiveTab),
    registerCommand('tab.next', () => cycleTab(1)),
    registerCommand('tab.previous', () => cycleTab(-1)),
    registerCommand('tab.duplicate', () => {
      const tab = getActiveTab();
      if (tab) duplicateTab(tab.id);
    }),
    registerCommand('edit.find', () => runEditorAction('actions.find')),
    registerCommand('edit.replace', () => runEditorAction('editor.action.startFindReplaceAction')),
    registerCommand('edit.toggleComment', () => runEditorAction('editor.action.commentLine')),
    registerCommand('edit.formatSql', formatActiveEditor),
    registerCommand('query.execute', runActiveTab),
    registerCommand('query.cancel', cancelActiveTab),
    registerCommand('view.toggleWordWrap', toggleWordWrap),
    registerCommand('view.editorFontIncrease', () => changeEditorFontSize(1)),
    registerCommand('view.editorFontDecrease', () => changeEditorFontSize(-1)),
    registerCommand('view.editorFontReset', () => changeEditorFontSize(0)),
  ];
  return () => offs.forEach((off) => off());
}
