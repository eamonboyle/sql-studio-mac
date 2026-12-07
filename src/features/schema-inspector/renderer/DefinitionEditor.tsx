import { useEffect, useRef } from 'react';
import { monaco, SQL_UNICODE_HIGHLIGHT, TSQL_LANGUAGE_ID } from '@features/query-editor/renderer';
import { useSettingsStore } from '@features/settings/renderer';

/** Read-only Monaco view of a module definition, on its own model (disposed on unmount). */
export function DefinitionEditor({ value }: { value: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const fontFamily = useSettingsStore((s) => s.settings.editorFontFamily);

  useEffect(() => {
    if (!hostRef.current) return;
    const model = monaco.editor.createModel(value, TSQL_LANGUAGE_ID);
    const editor = monaco.editor.create(hostRef.current, {
      model,
      readOnly: true,
      domReadOnly: true,
      unicodeHighlight: SQL_UNICODE_HIGHLIGHT,
      readOnlyMessage: { value: 'Definitions are read-only. Use "Open in editor" to edit a copy.' },
      automaticLayout: true,
      minimap: { enabled: false },
      fontSize: 12,
      lineHeight: 18,
      fontFamily,
      lineNumbersMinChars: 3,
      lineDecorationsWidth: 14,
      glyphMargin: false,
      folding: false,
      renderLineHighlight: 'none',
      scrollBeyondLastLine: false,
      padding: { top: 8, bottom: 8 },
      scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
      overviewRulerLanes: 0,
      overviewRulerBorder: false,
      hideCursorInOverviewRuler: true,
      contextmenu: false,
      occurrencesHighlight: 'off',
      selectionHighlight: false,
      matchBrackets: 'never',
      guides: { indentation: false },
      'semanticHighlighting.enabled': false,
      ariaLabel: 'Object definition (read-only)',
    });
    editorRef.current = editor;
    return () => {
      editor.dispose();
      model.dispose();
      editorRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one model per mounted definition
  }, [value]);

  useEffect(() => {
    editorRef.current?.updateOptions({ fontFamily });
  }, [fontFamily]);

  return <div ref={hostRef} className="h-full w-full" data-testid="inspector-definition-editor" />;
}
