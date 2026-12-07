/**
 * One Monaco model per query tab, kept alive while the tab is open, plus the per-tab view state
 * (cursor, selection, scroll) saved/restored when the single editor instance switches tabs.
 *
 * Dirty tracking uses Monaco's alternative version id: undoing back to the saved text makes the
 * tab clean again.
 */
import { monaco, TSQL_LANGUAGE_ID } from './monaco';
import { useTabsStore } from './tabsStore';

interface TabDocument {
  model: monaco.editor.ITextModel;
  /** Alternative version id of the saved baseline; -1 = never saved (always dirty). */
  savedVersionId: number;
  viewState: monaco.editor.ICodeEditorViewState | null;
  listener: monaco.IDisposable;
}

interface PendingReveal {
  line: number;
  column: number;
}

const documents = new Map<string, TabDocument>();
const pendingReveal = new Map<string, PendingReveal>();
const contentListeners = new Set<(tabId: string) => void>();

let editor: monaco.editor.IStandaloneCodeEditor | null = null;
let shownTabId: string | null = null;
let flash: monaco.editor.IEditorDecorationsCollection | null = null;
let flashTimer: ReturnType<typeof setTimeout> | undefined;

const FLASH_MS = 1400;

/** Creates (or replaces the text of) a tab's document. `dirty` marks restored unsaved text. */
export function createDocument(tabId: string, text: string, options: { dirty?: boolean } = {}): TabDocument {
  const existing = documents.get(tabId);
  if (existing) {
    existing.model.setValue(text);
    existing.savedVersionId = options.dirty ? -1 : existing.model.getAlternativeVersionId();
    useTabsStore.getState().setDirty(tabId, Boolean(options.dirty));
    return existing;
  }
  const model = monaco.editor.createModel(text, TSQL_LANGUAGE_ID);
  model.updateOptions({ tabSize: 4, insertSpaces: true });
  const doc: TabDocument = {
    model,
    savedVersionId: options.dirty ? -1 : model.getAlternativeVersionId(),
    viewState: null,
    listener: model.onDidChangeContent(() => {
      useTabsStore.getState().setDirty(tabId, model.getAlternativeVersionId() !== doc.savedVersionId);
      for (const fn of contentListeners) fn(tabId);
    }),
  };
  documents.set(tabId, doc);
  return doc;
}

export function getDocument(tabId: string): TabDocument {
  return documents.get(tabId) ?? createDocument(tabId, '');
}

export function hasDocument(tabId: string): boolean {
  return documents.has(tabId);
}

export function getText(tabId: string): string {
  return documents.get(tabId)?.model.getValue() ?? '';
}

export function getModel(tabId: string): monaco.editor.ITextModel | undefined {
  return documents.get(tabId)?.model;
}

export function tabIdOfModel(model: monaco.editor.ITextModel): string | undefined {
  for (const [tabId, doc] of documents) if (doc.model === model) return tabId;
  return undefined;
}

/** Marks the current text as the saved baseline. */
export function markSaved(tabId: string): void {
  const doc = documents.get(tabId);
  if (!doc) return;
  doc.savedVersionId = doc.model.getAlternativeVersionId();
  useTabsStore.getState().setDirty(tabId, false);
}

/** The text is no longer backed by any saved file: dirty until saved again (undo can't make it clean). */
export function markUnsaved(tabId: string): void {
  const doc = documents.get(tabId);
  if (!doc) return;
  doc.savedVersionId = -1;
  useTabsStore.getState().setDirty(tabId, true);
}

export function disposeDocument(tabId: string): void {
  const doc = documents.get(tabId);
  if (!doc) return;
  if (shownTabId === tabId) {
    editor?.setModel(null);
    shownTabId = null;
  }
  doc.listener.dispose();
  doc.model.dispose();
  documents.delete(tabId);
  pendingReveal.delete(tabId);
}

/** Called for every edit in any tab (used for debounced persistence). */
export function onAnyContentChange(fn: (tabId: string) => void): () => void {
  contentListeners.add(fn);
  return () => contentListeners.delete(fn);
}

// ---- the single editor instance ------------------------------------------------------------

export function attachEditor(instance: monaco.editor.IStandaloneCodeEditor | null): void {
  if (editor && editor !== instance && shownTabId) saveViewState();
  editor = instance;
  shownTabId = null;
}

export function getEditor(): monaco.editor.IStandaloneCodeEditor | null {
  return editor;
}

export function getShownTabId(): string | null {
  return shownTabId;
}

function saveViewState(): void {
  if (!editor || !shownTabId) return;
  const doc = documents.get(shownTabId);
  if (doc) doc.viewState = editor.saveViewState();
}

/** Swaps the editor to `tabId`'s model, restoring its cursor/selection/scroll. */
export function showTab(tabId: string | null): void {
  if (!editor || shownTabId === tabId) {
    if (tabId) applyPendingReveal(tabId);
    return;
  }
  saveViewState();
  shownTabId = tabId;
  if (!tabId) {
    editor.setModel(null);
    return;
  }
  const doc = getDocument(tabId);
  editor.setModel(doc.model);
  if (doc.viewState) editor.restoreViewState(doc.viewState);
  applyPendingReveal(tabId);
}

function applyPendingReveal(tabId: string): void {
  const target = pendingReveal.get(tabId);
  if (!target || !editor || shownTabId !== tabId) return;
  pendingReveal.delete(tabId);
  revealNow(target.line, target.column);
}

function revealNow(line: number, column: number): void {
  if (!editor) return;
  const model = editor.getModel();
  if (!model) return;
  const lineNumber = Math.max(1, Math.min(model.getLineCount(), Math.floor(line)));
  const col = Math.max(1, Math.min(model.getLineMaxColumn(lineNumber), Math.floor(column)));
  editor.setPosition({ lineNumber, column: col });
  editor.revealLineInCenterIfOutsideViewport(lineNumber, monaco.editor.ScrollType.Smooth);
  editor.focus();
  flash?.clear();
  clearTimeout(flashTimer);
  flash = editor.createDecorationsCollection([
    {
      range: new monaco.Range(lineNumber, 1, lineNumber, 1),
      options: { isWholeLine: true, className: 'sqlstudio-line-flash', stickiness: 1 },
    },
  ]);
  flashTimer = setTimeout(() => flash?.clear(), FLASH_MS);
}

/** Activates `tabId`, moves the cursor to line/column, scrolls it into view and flashes the line. */
export function revealEditorLine(tabId: string, line: number, column = 1): void {
  const store = useTabsStore.getState();
  if (!store.tabs.some((t) => t.id === tabId)) return;
  pendingReveal.set(tabId, { line, column });
  store.setActiveTab(tabId);
  // When the tab is already shown the editor host won't re-run showTab; apply directly.
  if (shownTabId === tabId) applyPendingReveal(tabId);
}

/** Text the Run command executes: the non-empty selection, else the whole document. */
export function executionTarget(tabId: string): { sql: string; startLine: number; startColumn: number } {
  const doc = documents.get(tabId);
  if (!doc) return { sql: '', startLine: 1, startColumn: 1 };
  const selection = editor && shownTabId === tabId ? editor.getSelection() : null;
  if (selection && !selection.isEmpty()) {
    return {
      sql: doc.model.getValueInRange(selection),
      startLine: selection.startLineNumber,
      startColumn: selection.startColumn,
    };
  }
  return { sql: doc.model.getValue(), startLine: 1, startColumn: 1 };
}
