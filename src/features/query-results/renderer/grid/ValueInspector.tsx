import { useEffect, useMemo, useRef, useState } from 'react';
import { Copy } from 'lucide-react';
import { formatColumnType, type CellValue } from '@features/query-execution/contracts';
import { monaco } from '@features/query-editor/renderer';
import { Button, Dialog, DialogContent, SegmentedControl } from '@shared/ui';
import { cellText, headerLabel, type ResultColumn } from '../model/cells';
import { detectFormat, formatJson, formatXml } from '../model/format';
import { formatCount, plural } from '../model/view';
import { writeClipboardText } from '../clipboard';
import { ensureValueLanguages, languageFor } from './valueLanguages';

export interface InspectTarget {
  column: ResultColumn;
  value: CellValue;
  rowNumber: number;
}

/** Full-value inspection: read-only Monaco, JSON/XML pretty-printed when valid. */
export function ValueInspector({ target, onClose }: { target: InspectTarget | null; onClose: () => void }) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      {target ? <InspectorBody target={target} /> : null}
    </Dialog>
  );
}

function InspectorBody({ target }: { target: InspectTarget }) {
  const { column, value } = target;
  const raw = value === null ? '' : cellText(value);
  const format = useMemo(() => (value === null ? 'text' : detectFormat(raw)), [raw, value]);
  const formatted = useMemo(
    () => (format === 'json' ? formatJson(raw) : format === 'xml' ? formatXml(raw) : null),
    [format, raw],
  );
  const [mode, setMode] = useState<'formatted' | 'raw'>('formatted');
  const [copied, setCopied] = useState(false);
  const shown = mode === 'formatted' && formatted !== null ? formatted : raw;
  const binary = typeof value === 'string' && /^0x[0-9a-f]*$/i.test(value);
  const size = binary ? plural((raw.length - 2) / 2, 'byte') : plural([...raw].length, 'character');
  const lines = raw.split(/\r\n|\r|\n/).length;
  const name = headerLabel(column).text;

  return (
    <DialogContent
      title={`Value of ${name}`}
      width={760}
      data-testid="value-inspector"
      // Focus the value (read-only editor) rather than the close button.
      onOpenAutoFocus={(e) => e.preventDefault()}
      footer={
        <>
          <span className="mr-auto text-xs text-tertiary">Read-only. Copied text is the raw value.</span>
          <Button
            onClick={() => {
              void writeClipboardText(raw).then(() => setCopied(true));
            }}
          >
            <Copy size={14} strokeWidth={1.75} />
            {copied ? 'Copied' : 'Copy value'}
          </Button>
        </>
      }
    >
      <div className="mb-2 flex items-center gap-3 text-xs text-secondary">
        <span className="font-mono">{formatColumnType(column)}</span>
        <span className="tabular-nums">{value === null ? 'NULL' : size}</span>
        {lines > 1 ? <span className="tabular-nums">{formatCount(lines)} lines</span> : null}
        <span className="tabular-nums">Row {formatCount(target.rowNumber)}</span>
        {formatted !== null ? (
          <SegmentedControl
            className="ml-auto"
            ariaLabel="Display"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'formatted' as const, label: format === 'json' ? 'Formatted JSON' : 'Formatted XML' },
              { value: 'raw' as const, label: 'Raw' },
            ]}
          />
        ) : null}
      </div>
      {value === null ? (
        <div className="flex h-24 items-center justify-center rounded-control border border-subtle text-sm text-tertiary italic">
          NULL
        </div>
      ) : (
        <ReadOnlyMonaco text={shown} language={languageFor(format)} />
      )}
    </DialogContent>
  );
}

function ReadOnlyMonaco({ text, language }: { text: string; language: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);

  useEffect(() => {
    if (!hostRef.current) return;
    ensureValueLanguages();
    const editor = monaco.editor.create(hostRef.current, {
      value: '',
      language: 'plaintext',
      readOnly: true,
      domReadOnly: true,
      automaticLayout: true,
      minimap: { enabled: false },
      wordWrap: 'on',
      lineNumbersMinChars: 3,
      glyphMargin: false,
      folding: false,
      renderLineHighlight: 'none',
      scrollBeyondLastLine: false,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--mono-font').trim(),
      fontSize: 12,
      lineHeight: 18,
      padding: { top: 6, bottom: 6 },
      scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
      overviewRulerLanes: 0,
      overviewRulerBorder: false,
      contextmenu: false,
      unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false },
    });
    editorRef.current = editor;
    editor.focus();
    return () => {
      editor.getModel()?.dispose();
      editor.dispose();
      editorRef.current = null;
    };
  }, []);

  useEffect(() => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) return;
    monaco.editor.setModelLanguage(model, language);
    editor.setValue(text);
  }, [text, language]);

  return (
    <div
      ref={hostRef}
      className="h-[420px] overflow-hidden rounded-control border border-subtle"
      data-testid="value-inspector-editor"
    />
  );
}
