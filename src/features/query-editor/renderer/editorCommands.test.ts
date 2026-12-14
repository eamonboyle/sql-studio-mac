import { afterEach, expect, it, vi } from 'vitest';
import { formatActiveEditor } from './editorCommands';

const workers: TestWorker[] = [];
class TestWorker {
  constructor() {
    workers.push(this);
  }
  postMessage = vi.fn();
  terminate = vi.fn();
  onmessage?: (event: { data: { text: string } | { error: string } }) => void;
}

let edit: () => void;
let switchTab: () => void;
const model = {
  getValueInRange: () => 'select 1',
  getVersionId: () => 1,
  getFullModelRange: () => ({}),
  isDisposed: () => false,
  onDidChangeContent: (fn: () => void) => {
    edit = fn;
    return { dispose: vi.fn() };
  },
};
const editor = {
  focus: vi.fn(),
  getModel: () => model,
  getSelection: () => null,
  executeEdits: vi.fn(),
  pushUndoStop: vi.fn(),
  onDidDispose: () => ({ dispose: vi.fn() }),
  onDidChangeModel: (fn: () => void) => {
    switchTab = fn;
    return { dispose: vi.fn() };
  },
};
const notify = vi.fn();
vi.mock('./formatting.worker?worker', () => ({
  get default() {
    return TestWorker;
  },
}));
vi.mock('./documents', () => ({ getEditor: () => editor }));
vi.mock('./actions', () => ({ notify: (...args: string[]) => notify(...args) }));
vi.mock('@features/settings/renderer', () => ({
  useSettingsStore: { getState: () => ({ settings: { formatting: {} } }) },
}));

afterEach(() => vi.useRealTimers());

it('drops formatter replies after edits, switching tabs or starting another format', () => {
  vi.useFakeTimers();
  formatActiveEditor();
  edit();
  formatActiveEditor();
  switchTab();
  formatActiveEditor();
  formatActiveEditor();
  for (const worker of workers.slice(0, 3)) {
    expect(worker.terminate).toHaveBeenCalled();
    worker.onmessage?.({ data: { text: 'stale' } });
  }
  expect(editor.executeEdits).not.toHaveBeenCalled();
  workers[3]!.onmessage?.({ data: { error: 'Invalid GO count' } });
  expect(notify).toHaveBeenCalledWith(expect.stringContaining('Invalid GO count'));
  expect(editor.executeEdits).not.toHaveBeenCalled();
  formatActiveEditor();
  workers[3]!.onmessage?.({ data: { text: 'SELECT 1' } });
  expect(editor.executeEdits).toHaveBeenCalledOnce();
  vi.runAllTimers();
  expect(workers[3]!.terminate).toHaveBeenCalled();
});
