import { useRef, type ReactNode } from 'react';
import { ENVIRONMENT_LABELS, envColor } from '@shared/environment';
import { Button, Dialog, DialogContent } from '@shared/ui';
import { dismissPrompt, usePromptStore } from './prompts';

function Prompt({
  title,
  testId,
  initialFocus,
  footer,
  children,
  width = 420,
}: {
  title: string;
  testId: string;
  initialFocus: React.RefObject<HTMLButtonElement | null>;
  footer: ReactNode;
  children: ReactNode;
  width?: number;
}) {
  return (
    <DialogContent
      title={title}
      width={width}
      data-testid={testId}
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        initialFocus.current?.focus();
      }}
      footer={footer}
    >
      {children}
    </DialogContent>
  );
}

/** "Run on Orders (Production)?" — without repeating the label when the name already says it. */
function productionTitle(name: string, label: string): string {
  return name.toLowerCase().includes(label.toLowerCase()) ? `Run on ${name}?` : `Run on ${name} (${label})?`;
}

/** Mounted once by the App shell: unsaved changes, open transaction and production confirmations. */
export function EditorDialogs() {
  const prompt = usePromptStore((s) => s.current);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  return (
    <Dialog open={Boolean(prompt)} onOpenChange={(open) => (open ? undefined : dismissPrompt())}>
      {prompt?.kind === 'unsaved' ? (
        <Prompt
          title={`Save changes to “${prompt.tabTitle}”?`}
          testId="unsaved-prompt"
          initialFocus={primaryRef}
          footer={
            <>
              <Button variant="ghost" className="mr-auto" onClick={() => prompt.resolve('discard')}>
                Don’t save
              </Button>
              <Button variant="ghost" onClick={() => prompt.resolve('cancel')}>
                Cancel
              </Button>
              <Button ref={primaryRef} variant="primary" onClick={() => prompt.resolve('save')}>
                Save
              </Button>
            </>
          }
        >
          <p className="text-sm text-secondary">Your changes will be lost if you don’t save them.</p>
        </Prompt>
      ) : null}

      {prompt?.kind === 'openTransaction' ? (
        <Prompt
          title={
            prompt.reason === 'close'
              ? 'Close tab with an open transaction?'
              : 'Change connection with an open transaction?'
          }
          testId="open-transaction-prompt"
          initialFocus={cancelRef}
          footer={
            <>
              <Button ref={cancelRef} variant="ghost" onClick={() => prompt.resolve(false)}>
                Cancel
              </Button>
              <Button variant="danger" onClick={() => prompt.resolve(true)}>
                {prompt.reason === 'close' ? 'Close and roll back' : 'Disconnect and roll back'}
              </Button>
            </>
          }
        >
          <p className="text-sm text-primary">
            {prompt.count === null
              ? `“${prompt.tabTitle}” may have an open transaction (its count couldn’t be read).`
              : `“${prompt.tabTitle}” has an open transaction (${prompt.count}).`}{' '}
            <span className="text-secondary">
              {prompt.reason === 'close' ? 'Closing it' : 'Changing the connection'} disconnects the session and SQL
              Server rolls back uncommitted work.
            </span>
          </p>
        </Prompt>
      ) : null}

      {prompt?.kind === 'production' ? (
        <Prompt
          title={productionTitle(prompt.connectionName, ENVIRONMENT_LABELS[prompt.environment])}
          testId="production-prompt"
          initialFocus={cancelRef}
          width={480}
          footer={
            <>
              <Button ref={cancelRef} variant="ghost" onClick={() => prompt.resolve(false)}>
                Cancel
              </Button>
              <Button variant="danger" onClick={() => prompt.resolve(true)}>
                Run on production
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-3">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-secondary">Connection</dt>
              <dd className="flex min-w-0 items-center gap-1.5 text-primary">
                <span
                  aria-hidden
                  className="size-1.5 shrink-0 rounded-full"
                  style={{ background: envColor(prompt.environment, prompt.environmentColor) }}
                />
                <span className="truncate font-medium">{prompt.connectionName}</span>
              </dd>
              <dt className="text-secondary">Server</dt>
              <dd className="truncate text-primary select-text">{prompt.server}</dd>
              <dt className="text-secondary">Database</dt>
              <dd className="truncate text-primary select-text">{prompt.database ?? 'Default database'}</dd>
            </dl>
            <div className="rounded-control border border-subtle bg-surface">
              <pre
                className="overflow-hidden px-2.5 py-2 font-mono text-xs leading-5 text-primary select-text"
                data-testid="production-preview"
              >
                {prompt.preview.map((line, i) => (
                  <div key={i} className="truncate">
                    {line || ' '}
                  </div>
                ))}
              </pre>
              {prompt.more > 0 ? (
                <div className="border-t border-subtle px-2.5 py-1 text-xs text-tertiary tabular-nums">
                  {prompt.more.toLocaleString()} more {prompt.more === 1 ? 'line' : 'lines'}
                </div>
              ) : null}
            </div>
          </div>
        </Prompt>
      ) : null}
    </Dialog>
  );
}
