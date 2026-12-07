import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { CircleAlert, Copy, Info, TriangleAlert } from 'lucide-react';
import type { TabExecution } from '@features/query-execution/renderer';
import { revealEditorLine } from '@features/query-editor/renderer';
import { Button, Tooltip, cn } from '@shared/ui';
import { buildMessageLines, messagesToText, type MessageLine } from './model/messages';
import { writeClipboardText } from './clipboard';

const ICON: Partial<Record<MessageLine['tone'], ReactNode>> = {
  error: <CircleAlert size={14} strokeWidth={1.75} />,
  warning: <TriangleAlert size={14} strokeWidth={1.75} />,
  app: <Info size={14} strokeWidth={1.75} />,
};

const ROW_ESTIMATE = 18;
const GAP = 8;

/**
 * SSMS-style Messages: errors (Msg/Level/State/Line) in the error color, PRINT/info in primary
 * text, row counts and system lines secondary. Virtualised (a PRINT loop can emit thousands of
 * lines); follows new output unless scrolled up. Cmd+A then Cmd+C (or the Copy button) copies
 * every line, not only the rendered ones.
 */
export function MessagesPanel({
  tabId,
  execution,
  onNotify,
}: {
  tabId: string;
  execution: TabExecution | undefined;
  onNotify?: (message: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const allSelected = useRef(false);
  // `messages` is appended in place; messagesVersion (and the finishing fields) say when to rebuild.
  const version = execution?.messagesVersion ?? execution?.messages.length;
  const lines = useMemo(
    () => (execution ? buildMessageLines(execution) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rebuilt on content changes, not on every row batch
    [execution?.executionId, version, execution?.status, execution?.error, execution?.finishedAt],
  );
  const count = lines.length;

  // eslint-disable-next-line react-hooks/incompatible-library -- rows render from virtualizer state each render
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => ROW_ESTIMATE + (lines[i]?.gapBefore ? GAP : 0),
    overscan: 24,
    paddingStart: GAP,
    paddingEnd: GAP,
  });
  const totalSize = virtualizer.getTotalSize();

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [count, totalSize]);

  const copyAll = () =>
    writeClipboardText(messagesToText(lines)).then(
      () => onNotify?.('Copied messages'),
      () => onNotify?.('Could not copy to the clipboard'),
    );

  if (!execution) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-secondary" data-testid="messages-panel">
        No messages yet. Messages from SQL Server appear here when you run a query.
      </div>
    );
  }

  return (
    <div className="relative h-full min-h-0" data-testid="messages-panel">
      <div
        ref={scrollRef}
        tabIndex={0}
        aria-label="Messages"
        data-testid="messages-scroll"
        className="h-full overflow-auto font-mono text-sm outline-none select-text focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-focus"
        onScroll={(e) => {
          const el = e.currentTarget;
          stickRef.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 8;
        }}
        onMouseDown={() => (allSelected.current = false)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
            e.preventDefault();
            allSelected.current = true;
            window.getSelection()?.selectAllChildren(e.currentTarget);
          }
        }}
        onCopy={(e) => {
          if (!allSelected.current) return;
          e.preventDefault();
          e.clipboardData.setData('text/plain', messagesToText(lines));
        }}
      >
        <div className="relative w-full" style={{ height: totalSize }}>
          {virtualizer.getVirtualItems().map((item) => {
            const line = lines[item.index]!;
            return (
              <div
                key={item.key}
                ref={virtualizer.measureElement}
                data-index={item.index}
                className={cn('absolute inset-x-0 top-0', line.gapBefore && 'pt-2')}
                style={{ transform: `translateY(${item.start}px)` }}
              >
                <MessageRow line={line} tabId={tabId} />
              </div>
            );
          })}
        </div>
      </div>
      {count > 0 ? (
        <div className="absolute top-1.5 right-3">
          <Tooltip label="Copy all messages">
            <Button
              variant="ghost"
              size="icon"
              aria-label="Copy all messages"
              className="bg-surface"
              onClick={() => void copyAll()}
            >
              <Copy size={14} strokeWidth={1.75} />
            </Button>
          </Tooltip>
        </div>
      ) : null}
    </div>
  );
}

function MessageRow({ line, tabId }: { line: MessageLine; tabId: string }) {
  const icon = ICON[line.tone];
  const content = (
    <>
      <span className="mt-px inline-flex w-4 shrink-0 justify-center" aria-hidden>
        {icon}
      </span>
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
        {line.label ? <span className="mr-2 font-sans font-semibold">{line.label}</span> : null}
        {line.text}
      </span>
    </>
  );
  const className = cn(
    'flex w-full gap-1.5 px-3 py-0.5 text-left leading-[18px]',
    line.tone === 'error' && 'text-error',
    line.tone === 'app' && 'text-error',
    line.tone === 'warning' && 'text-warning',
    line.tone === 'primary' && 'text-primary',
    line.tone === 'secondary' && 'text-secondary',
  );
  const editorLine = line.editorLine;
  if (editorLine !== undefined) {
    return (
      <button
        type="button"
        data-testid="message-line"
        data-kind={line.kind}
        title={`Go to line ${editorLine}`}
        className={cn(className, 'cursor-pointer select-text hover:bg-error-soft')}
        onClick={() => {
          // Don't steal a text selection the user is making.
          if (window.getSelection()?.toString()) return;
          revealEditorLine(tabId, editorLine, line.column);
        }}
      >
        {content}
      </button>
    );
  }
  return (
    <div data-testid="message-line" data-kind={line.kind} className={className}>
      {content}
    </div>
  );
}
