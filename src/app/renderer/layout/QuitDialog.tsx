import { Button, Dialog, DialogContent } from '@shared/ui';
import { useQuitStore } from '../quit';
import type { QuitSummary } from '../quitSummary';

function TabList({ titles }: { titles: string[] }) {
  const shown = titles.slice(0, 6);
  return (
    <ul className="mt-1 list-disc pl-4 text-sm text-primary">
      {shown.map((t, i) => (
        <li key={`${t}-${i}`} className="truncate">
          {t}
        </li>
      ))}
      {titles.length > shown.length ? (
        <li className="list-none text-secondary">and {titles.length - shown.length} more</li>
      ) : null}
    </ul>
  );
}

export function quitMessage(summary: QuitSummary): { title: string; discard: string } {
  const { dirtyTabs, transactionTabs } = summary;
  if (dirtyTabs.length > 0) return { title: 'Quit with unsaved changes?', discard: 'Discard and quit' };
  return {
    title: `Quit with ${transactionTabs.length === 1 ? 'an open transaction' : 'open transactions'}?`,
    discard: 'Quit',
  };
}

/** Confirmation shown when quitting or closing the window would lose unsaved text or open transactions. */
export function QuitDialog() {
  const summary = useQuitStore((s) => s.summary);
  const resolve = useQuitStore((s) => s.resolve);
  const message = summary ? quitMessage(summary) : null;

  return (
    <Dialog open={summary !== null} onOpenChange={(open) => (open ? undefined : resolve('cancel'))}>
      {summary && message ? (
        <DialogContent
          title={message.title}
          width={440}
          data-testid="quit-dialog"
          className="top-[22%]"
          footer={
            <>
              <Button variant="ghost" onClick={() => resolve('cancel')} data-testid="quit-cancel">
                Cancel
              </Button>
              <Button variant="danger" onClick={() => resolve('quit')} data-testid="quit-confirm">
                {message.discard}
              </Button>
            </>
          }
        >
          <div className="space-y-3 text-sm text-secondary">
            {summary.dirtyTabs.length > 0 ? (
              <div data-testid="quit-dirty">
                {summary.dirtyTabs.length === 1 ? 'This tab has' : `${summary.dirtyTabs.length} tabs have`} unsaved
                changes that will be lost:
                <TabList titles={summary.dirtyTabs} />
              </div>
            ) : null}
            {summary.transactionTabs.length > 0 ? (
              <div data-testid="quit-transactions">
                {summary.transactionTabs.length === 1
                  ? '1 tab has an open transaction'
                  : `${summary.transactionTabs.length} tabs have open transactions`}
                . Quitting disconnects {summary.transactionTabs.length === 1 ? 'it' : 'them'} and SQL Server rolls back
                uncommitted work.
                <TabList titles={summary.transactionTabs} />
              </div>
            ) : null}
          </div>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
