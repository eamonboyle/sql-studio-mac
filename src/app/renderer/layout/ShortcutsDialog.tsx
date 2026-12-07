import { create } from 'zustand';
import { COMMAND_SHORTCUTS, type AppCommandId } from '@app/contracts';
import { Dialog, DialogContent, Kbd } from '@shared/ui';

export const useShortcutsDialog = create<{ open: boolean; setOpen(open: boolean): void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

type Entry = [label: string, shortcut: AppCommandId | { keys: string }];

/** Menu commands read their keys from COMMAND_SHORTCUTS; `{ keys }` rows are surface-local keys. */
const GROUPS: ReadonlyArray<{ title: string; entries: readonly Entry[] }> = [
  {
    title: 'Queries',
    entries: [
      ['Run query or selection', 'query.execute'],
      ['Run (alternative)', { keys: 'F5' }],
      ['Stop execution', 'query.cancel'],
      ['Format SQL', 'edit.formatSql'],
      ['Toggle comment', 'edit.toggleComment'],
      ['Find', 'edit.find'],
      ['Replace', 'edit.replace'],
    ],
  },
  {
    title: 'Tabs and files',
    entries: [
      ['New query', 'file.newQuery'],
      ['Open file', 'file.open'],
      ['Save', 'file.save'],
      ['Save as', 'file.saveAs'],
      ['Next tab', 'tab.next'],
      ['Previous tab', 'tab.previous'],
      ['Close tab', 'tab.close'],
      ['Rename focused tab', { keys: 'F2' }],
    ],
  },
  {
    title: 'Panes',
    entries: [
      ['Focus explorer', 'view.focusExplorer'],
      ['Focus editor', 'view.focusEditor'],
      ['Focus results', 'view.focusResults'],
      ['Next pane', 'view.focusNextPane'],
      ['Previous pane', 'view.focusPreviousPane'],
      ['Toggle explorer', 'view.toggleExplorer'],
      ['Query history', 'view.toggleHistory'],
      ['Context menu', { keys: 'Shift+F10' }],
    ],
  },
  {
    title: 'Editor',
    entries: [
      ['Word wrap', { keys: 'Alt+Z' }],
      ['Larger editor font', { keys: 'CmdOrCtrl+Alt+=' }],
      ['Smaller editor font', { keys: 'CmdOrCtrl+Alt+-' }],
      ['Reset editor font', { keys: 'CmdOrCtrl+Alt+0' }],
    ],
  },
  {
    title: 'Results grid',
    entries: [
      ['Copy selection', { keys: 'CmdOrCtrl+C' }],
      ['Copy with headers', { keys: 'CmdOrCtrl+Shift+C' }],
      ['Select all', { keys: 'CmdOrCtrl+A' }],
      ['Inspect cell value', { keys: 'Enter' }],
    ],
  },
  {
    title: 'App',
    entries: [
      ['Settings', 'app.settings'],
      ['Zoom in', 'view.zoomIn'],
      ['Zoom out', 'view.zoomOut'],
      ['Actual size', 'view.zoomReset'],
    ],
  },
];

function keysOf(shortcut: Entry[1]): string | undefined {
  return typeof shortcut === 'string' ? COMMAND_SHORTCUTS[shortcut] : shortcut.keys;
}

/** Help ▸ Keyboard shortcuts: every menu accelerator plus the keys that only work inside a surface. */
export function ShortcutsDialog() {
  const open = useShortcutsDialog((s) => s.open);
  const setOpen = useShortcutsDialog((s) => s.setOpen);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent title="Keyboard shortcuts" width={820} data-testid="shortcuts-dialog" className="top-[10%]">
        <div className="grid grid-cols-3 gap-x-8 gap-y-4">
          {GROUPS.map((group) => (
            <section key={group.title} aria-label={group.title}>
              <h3 className="mb-1 text-sm font-medium text-primary">{group.title}</h3>
              <dl className="text-sm">
                {group.entries.map(([label, shortcut]) => {
                  const keys = keysOf(shortcut);
                  return keys ? (
                    <div key={label} className="flex h-6 items-center gap-4">
                      <dt className="min-w-0 flex-1 truncate text-secondary">{label}</dt>
                      <dd>
                        <Kbd shortcut={keys} className="text-sm text-primary" />
                      </dd>
                    </div>
                  ) : null;
                })}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
