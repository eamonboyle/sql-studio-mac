import { useEffect, type ReactNode } from 'react';
import { SegmentedControl } from '@shared/ui';
import { registerCommand } from '@app/renderer/commands';
import { useLayoutStore } from '@features/workspace/renderer';
import { HistoryPanel } from './HistoryPanel';
import { subscribeHistoryChanges, useHistoryStore, type SidebarView } from './historyStore';

const OPTIONS: { value: SidebarView; label: string }[] = [
  { value: 'explorer', label: 'Explorer' },
  { value: 'history', label: 'History' },
];

/**
 * Sidebar content with an Explorer | History switch. The explorer stays mounted (hidden) while
 * History is shown so its tree state and scroll position survive. Registers `view.toggleHistory`.
 */
export function SidebarViews({ explorer }: { explorer: ReactNode }) {
  const view = useHistoryStore((s) => s.view);
  const setView = useHistoryStore((s) => s.setView);

  useEffect(() => subscribeHistoryChanges(), []);
  useEffect(
    () =>
      registerCommand('view.toggleHistory', () => {
        const layout = useLayoutStore.getState();
        const history = useHistoryStore.getState();
        if (layout.explorerCollapsed) layout.toggleExplorer();
        else if (history.view === 'history') return history.setView('explorer');
        history.setView('history');
        useHistoryStore.setState((s) => ({ focusSearch: s.focusSearch + 1 }));
      }),
    [],
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center border-b border-subtle px-2 py-1.5">
        <SegmentedControl
          ariaLabel="Sidebar view"
          value={view}
          options={OPTIONS}
          onChange={setView}
          className="w-full [&>*]:flex-1 [&>*]:justify-center"
        />
      </div>
      <div className="min-h-0 flex-1" hidden={view !== 'explorer'}>
        {explorer}
      </div>
      {view === 'history' ? (
        <div className="min-h-0 flex-1">
          <HistoryPanel />
        </div>
      ) : null}
    </div>
  );
}
