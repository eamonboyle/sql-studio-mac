/**
 * Quit / window-close confirmation (renderer half of the handshake in src/app/main/quit.ts).
 * Dirty text only matters when it would be lost, i.e. restoreUnsavedText is off. Open transactions
 * always matter: quitting disconnects the session and SQL Server rolls the work back.
 */
import { create } from 'zustand';
import { appQuitDecision, appQuitRequested } from '@app/contracts';
import { ipc } from '@shared/ipc/renderer/client';
import { useExecutionStore } from '@features/query-execution/renderer';
import { flushTabs, useTabsStore } from '@features/query-editor/renderer';
import { useSettingsStore } from '@features/settings/renderer';
import { flushLayout } from '@features/workspace/renderer';
import { summarizeQuit, type QuitSummary } from './quitSummary';

/** Main falls back to a native dialog after 3 s without an answer; never let the flush run into it. */
const FLUSH_TIMEOUT_MS = 1500;

/**
 * Answers 'quit' once the open tabs and layout are on disk: their writes are debounced, and the beforeunload flush
 * races the process exit, so text kept for restore (restoreUnsavedText) could be lost otherwise.
 */
async function approveQuit(requestId: string): Promise<void> {
  await Promise.race([
    Promise.all([flushTabs(), flushLayout()]),
    new Promise((resolve) => setTimeout(resolve, FLUSH_TIMEOUT_MS)),
  ]);
  await ipc.invoke(appQuitDecision, { requestId, decision: 'quit' });
}

interface QuitState {
  requestId: string | null;
  summary: QuitSummary | null;
  resolve(decision: 'quit' | 'cancel'): void;
}

export const useQuitStore = create<QuitState>((set, get) => ({
  requestId: null,
  summary: null,
  resolve(decision) {
    const { requestId } = get();
    set({ requestId: null, summary: null });
    if (!requestId) return;
    if (decision === 'quit') void approveQuit(requestId);
    else void ipc.invoke(appQuitDecision, { requestId, decision });
  },
}));

function currentSummary(): QuitSummary {
  const counts = Object.fromEntries(
    Object.entries(useExecutionStore.getState().sessions).map(([id, s]) => [id, s?.transactionCount]),
  );
  return summarizeQuit(useTabsStore.getState().tabs, counts, useSettingsStore.getState().settings.restoreUnsavedText);
}

/** Answers main's quit request: straight away when nothing is at risk, else via the dialog. */
export function subscribeQuitRequests(): () => void {
  return ipc.on(appQuitRequested, ({ requestId }) => {
    const summary = currentSummary();
    if (summary.dirtyTabs.length === 0 && summary.transactionTabs.length === 0) {
      void approveQuit(requestId);
      return;
    }
    // A newer request replaces an unanswered one (it would have been cancelled by main already).
    useQuitStore.setState({ requestId, summary });
    void ipc.invoke(appQuitDecision, { requestId, decision: 'pending' });
  });
}
