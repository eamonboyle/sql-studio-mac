/** Editor-surface commands: find/replace, comment, format, word wrap and editor font size. */
import { DEFAULT_SETTINGS } from '@features/settings/contracts';
import { useSettingsStore } from '@features/settings/renderer';
import { notify } from './actions';
import { getEditor } from './documents';
import { useEditorUiStore } from './editorUiStore';
import type { FormatRequest, FormatResult } from './formatting.worker';
import FormatWorker from './formatting.worker?worker';

const FONT_MIN = 9;
const FONT_MAX = 32;

/** Focuses the editor and runs a built-in Monaco action (works when invoked from the menu). */
export function runEditorAction(actionId: string): void {
  const editor = getEditor();
  if (!editor?.getModel()) return;
  editor.focus();
  void editor.getAction(actionId)?.run();
}

let cancelFormat: (() => void) | undefined;
let idleFormatter: Worker | undefined;
let releaseTimer: ReturnType<typeof setTimeout> | undefined;

/** Reuse the initialized parser for nearby commands, without keeping a large worker heap indefinitely. */
function releaseFormatter(worker: Worker): void {
  worker.onmessage = worker.onerror = worker.onmessageerror = null;
  idleFormatter = worker;
  releaseTimer = setTimeout(() => {
    worker.terminate();
    idleFormatter = undefined;
  }, 30_000);
}

/** Formats the selection (or the whole document) as one undoable edit. */
export function formatActiveEditor(): void {
  cancelFormat?.();
  const editor = getEditor();
  const model = editor?.getModel();
  if (!editor || !model) return;
  const selection = editor.getSelection();
  const whole = !selection || selection.isEmpty();
  const range = whole ? model.getFullModelRange() : selection;
  const original = model.getValueInRange(range);
  if (!original.trim()) return;
  const version = model.getVersionId();
  let worker: Worker;
  try {
    clearTimeout(releaseTimer);
    worker = idleFormatter ?? new FormatWorker();
    idleFormatter = undefined;
  } catch {
    notify("Couldn't start the SQL formatter.");
    return;
  }
  const finish = () => {
    cancelFormat = undefined;
    for (const listener of listeners) listener.dispose();
  };
  const cancel = () => {
    if (cancelFormat !== cancel) return;
    finish();
    worker.terminate();
  };
  const listeners = [editor.onDidChangeModel(cancel), model.onDidChangeContent(cancel), editor.onDidDispose(cancel)];
  cancelFormat = cancel;
  const fail = () => {
    if (cancelFormat !== cancel) return;
    cancel();
    notify("Couldn't format this SQL. The formatter stopped unexpectedly.");
  };
  worker.onerror = worker.onmessageerror = fail;
  worker.onmessage = ({ data }: MessageEvent<FormatResult>) => {
    if (cancelFormat !== cancel) return;
    finish();
    releaseFormatter(worker);
    if (editor !== getEditor() || model.isDisposed() || editor.getModel() !== model || model.getVersionId() !== version)
      return;
    if ('error' in data) {
      notify(`Couldn't format this SQL. ${data.error}`);
      return;
    }
    const text = !whole && !original.endsWith('\n') ? data.text.replace(/\n$/, '') : data.text;
    if (text === original) return;
    editor.pushUndoStop();
    editor.executeEdits('format-sql', [{ range, text, forceMoveMarkers: true }]);
    editor.pushUndoStop();
  };
  editor.focus();
  try {
    worker.postMessage({
      sql: original,
      options: useSettingsStore.getState().settings.formatting,
    } satisfies FormatRequest);
  } catch {
    fail();
  }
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
