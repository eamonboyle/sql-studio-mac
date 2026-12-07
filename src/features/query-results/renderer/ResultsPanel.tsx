import { useEffect } from 'react';
import { useActiveTab, useTabsStore } from '@features/query-editor/renderer';
import { useTabExecution } from '@features/query-execution/renderer';
import { ResultsView } from './ResultsView';
import { useResultsStore } from './resultsStore';

/** Drops per-tab results UI state (view, widths, sort) when its query tab closes. */
function useForgetClosedTabs() {
  useEffect(
    () =>
      useTabsStore.subscribe((state, prev) => {
        if (state.tabs === prev.tabs) return;
        const open = new Set(state.tabs.map((t) => t.id));
        for (const tab of prev.tabs) if (!open.has(tab.id)) useResultsStore.getState().forgetTab(tab.id);
      }),
    [],
  );
}

/** Results region for the active query tab (mounted by the workspace layout). */
export function ResultsPanel({ maximized, onToggleMaximize }: { maximized: boolean; onToggleMaximize: () => void }) {
  useForgetClosedTabs();
  const tab = useActiveTab();
  const execution = useTabExecution(tab?.id);
  return (
    <ResultsView tabId={tab?.id} execution={execution} maximized={maximized} onToggleMaximize={onToggleMaximize} />
  );
}
