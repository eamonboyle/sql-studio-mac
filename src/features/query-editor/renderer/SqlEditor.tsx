import { useEffect, useRef } from 'react';
import { CircleAlert, FileCode2, Info, X } from 'lucide-react';
import { Button, EmptyState, Kbd, cn } from '@shared/ui';
import { runCommand } from '@app/renderer/commands';
import { applyDocumentTheme, useResolvedTheme, useSettingsStore } from '@features/settings/renderer';
import { registerCompletion } from './completionProvider';
import { attachEditor, showTab } from './documents';
import { defineMonacoTheme, monaco, SQL_UNICODE_HIGHLIGHT } from './monaco';
import { useEditorUiStore } from './editorUiStore';
import './editor.css';
import { useTabsStore } from './tabsStore';

const { KeyMod, KeyCode } = monaco;

/**
 * Editor keys routed to app commands. Monaco calls preventDefault for every key it binds, so the
 * native menu accelerator does not ALSO fire while the editor is focused (ADR 0005); runCommand's
 * duplicate window is the safety net.
 */
const EDITOR_KEYS: ReadonlyArray<[keybinding: number, command: Parameters<typeof runCommand>[0]]> = [
  [KeyMod.CtrlCmd | KeyCode.Enter, 'query.execute'],
  [KeyCode.F5, 'query.execute'],
  // Overrides Monaco's Cmd+. (quick fix) — macOS "cancel" convention.
  [KeyMod.CtrlCmd | KeyCode.Period, 'query.cancel'],
  [KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyF, 'edit.formatSql'],
  [KeyMod.Alt | KeyCode.KeyZ, 'view.toggleWordWrap'],
  [KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.Equal, 'view.editorFontIncrease'],
  [KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.Minus, 'view.editorFontDecrease'],
  [KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.Digit0, 'view.editorFontReset'],
  // Pane cycling must work from inside the editor (Tab is for indentation here).
  [KeyCode.F6, 'view.focusNextPane'],
  [KeyMod.Shift | KeyCode.F6, 'view.focusPreviousPane'],
];

/**
 * The single Monaco editor instance. Each tab owns a model (documents.ts); switching tabs swaps
 * the model and restores that tab's view state.
 */
export function SqlEditor() {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const theme = useResolvedTheme();
  const fontFamily = useSettingsStore((s) => s.settings.editorFontFamily);
  const fontSize = useSettingsStore((s) => s.settings.editorFontSize);
  const wordWrap = useEditorUiStore((s) => s.wordWrap);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const empty = useTabsStore((s) => s.restored && s.tabs.length === 0);

  useEffect(() => {
    if (!hostRef.current) return;
    registerCompletion();
    applyDocumentTheme(theme);
    const editor = monaco.editor.create(hostRef.current, {
      model: null,
      theme: defineMonacoTheme(theme),
      automaticLayout: true,
      minimap: { enabled: false },
      fontLigatures: false,
      lineNumbersMinChars: 4,
      lineDecorationsWidth: 8,
      glyphMargin: false,
      folding: true,
      showFoldingControls: 'mouseover',
      renderLineHighlight: 'line',
      scrollBeyondLastLine: false,
      smoothScrolling: false,
      cursorBlinking: 'solid',
      cursorSmoothCaretAnimation: 'off',
      padding: { top: 8, bottom: 8 },
      scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      overviewRulerBorder: false,
      fixedOverflowWidgets: true,
      autoIndent: 'full',
      matchBrackets: 'always',
      bracketPairColorization: { enabled: false },
      guides: { indentation: true, bracketPairs: false },
      suggest: { showWords: false, preview: false, showIcons: true },
      quickSuggestions: { other: true, comments: false, strings: false },
      quickSuggestionsDelay: 80,
      wordBasedSuggestions: 'off',
      acceptSuggestionOnEnter: 'smart',
      tabCompletion: 'on',
      find: { addExtraSpaceOnTop: false, seedSearchStringFromSelection: 'selection' },
      contextmenu: true,
      'semanticHighlighting.enabled': false,
      unicodeHighlight: SQL_UNICODE_HIGHLIGHT,
      ariaLabel: 'SQL editor',
    });
    editorRef.current = editor;
    attachEditor(editor);

    for (const [keybinding, command] of EDITOR_KEYS) editor.addCommand(keybinding, () => runCommand(command, 'editor'));

    const publishCursor = () => {
      const selection = editor.getSelection();
      const model = editor.getModel();
      if (!selection || !model) return;
      useEditorUiStore.getState().setCursor({
        line: selection.positionLineNumber,
        column: selection.positionColumn,
        selected: model.getValueLengthInRange(selection),
      });
    };
    const cursor = editor.onDidChangeCursorSelection(publishCursor);
    // Switching tabs restores another view state; reflect its cursor in the status bar.
    const modelChange = editor.onDidChangeModel(() => queueMicrotask(publishCursor));

    return () => {
      cursor.dispose();
      modelChange.dispose();
      attachEditor(null);
      editor.setModel(null);
      editor.dispose();
      editorRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- create once
  }, []);

  useEffect(() => {
    showTab(activeTabId || null);
  }, [activeTabId]);

  useEffect(() => {
    // Child effects run before the shell's; make sure tokens reflect `theme` before reading them.
    applyDocumentTheme(theme);
    monaco.editor.setTheme(defineMonacoTheme(theme));
  }, [theme]);

  useEffect(() => {
    editorRef.current?.updateOptions({ fontFamily, fontSize, lineHeight: Math.round(fontSize * 1.55) });
    void document.fonts.ready.then(() => monaco.editor.remeasureFonts());
  }, [fontFamily, fontSize]);

  useEffect(() => {
    editorRef.current?.updateOptions({ wordWrap: wordWrap ? 'on' : 'off' });
  }, [wordWrap]);

  return (
    <div className="relative h-full w-full">
      <div ref={hostRef} className={cn('h-full w-full', empty && 'invisible')} data-testid="sql-editor" />
      <EditorNotice />
      {empty ? (
        <div className="absolute inset-0 flex items-center justify-center" data-testid="editor-empty">
          <EmptyState
            icon={<FileCode2 strokeWidth={1.75} />}
            title="No open queries"
            description="Open a new query tab or a .sql file."
            action={
              <div className="flex items-center gap-2">
                <Button onClick={() => runCommand('file.newQuery')}>
                  New query <Kbd shortcut="CmdOrCtrl+N" className="text-tertiary" />
                </Button>
                <Button variant="ghost" onClick={() => runCommand('file.open')}>
                  Open file…
                </Button>
              </div>
            }
          />
        </div>
      ) : null}
    </div>
  );
}

/** Transient error/info line above the editor (file, connection and format failures). */
function EditorNotice() {
  const notice = useEditorUiStore((s) => s.notice);
  const clear = () => useEditorUiStore.getState().setNotice(null);
  useEffect(() => {
    if (!notice || notice.kind === 'error') return;
    const timer = setTimeout(clear, 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  if (!notice) return null;
  const Icon = notice.kind === 'error' ? CircleAlert : Info;
  return (
    <div
      role={notice.kind === 'error' ? 'alert' : 'status'}
      data-testid="editor-notice"
      className={cn(
        'absolute inset-x-0 top-0 z-20 flex min-h-7 items-center gap-2 border-b border-subtle bg-raised py-1 pr-1 pl-3 text-sm',
        notice.kind === 'error' ? 'text-error' : 'text-secondary',
      )}
    >
      <Icon size={14} strokeWidth={1.75} className="shrink-0" />
      <span className="min-w-0 flex-1 select-text">{notice.message}</span>
      <Button variant="ghost" size="icon" aria-label="Dismiss" onClick={clear}>
        <X size={14} strokeWidth={1.75} />
      </Button>
    </div>
  );
}
