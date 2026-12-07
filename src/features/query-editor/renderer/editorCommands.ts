/** Editor-surface commands: find/replace, comment, format, word wrap and editor font size. */
import { DEFAULT_SETTINGS } from '@features/settings/contracts';
import { useSettingsStore } from '@features/settings/renderer';
import { notify } from './actions';
import { getEditor } from './documents';
import { useEditorUiStore } from './editorUiStore';
import { formatSql } from './formatting';

const FONT_MIN = 9;
const FONT_MAX = 32;

/** Focuses the editor and runs a built-in Monaco action (works when invoked from the menu). */
export function runEditorAction(actionId: string): void {
  const editor = getEditor();
  if (!editor?.getModel()) return;
  editor.focus();
  void editor.getAction(actionId)?.run();
}

/** Formats the selection (or the whole document) as one undoable edit. */
export function formatActiveEditor(): void {
  const editor = getEditor();
  const model = editor?.getModel();
  if (!editor || !model) return;
  const selection = editor.getSelection();
  const whole = !selection || selection.isEmpty();
  const range = whole ? model.getFullModelRange() : selection;
  const original = model.getValueInRange(range);
  if (!original.trim()) return;
  let text: string;
  try {
    text = formatSql(original, useSettingsStore.getState().settings.formatting);
  } catch (err) {
    notify(`Couldn't format this SQL. ${err instanceof Error ? err.message : ''}`.trim());
    return;
  }
  if (!whole && !/\n$/.test(original)) text = text.replace(/\n$/, '');
  if (text === original) return;
  editor.pushUndoStop();
  editor.executeEdits('format-sql', [{ range, text, forceMoveMarkers: true }]);
  editor.pushUndoStop();
  editor.focus();
}

export function toggleWordWrap(): void {
  const ui = useEditorUiStore.getState();
  ui.setWordWrap(!ui.wordWrap);
}

export function changeEditorFontSize(delta: 1 | -1 | 0): void {
  const settings = useSettingsStore.getState();
  const current = settings.settings.editorFontSize;
  const next = delta === 0 ? DEFAULT_SETTINGS.editorFontSize : Math.min(FONT_MAX, Math.max(FONT_MIN, current + delta));
  if (next !== current) void settings.update({ editorFontSize: next });
}
