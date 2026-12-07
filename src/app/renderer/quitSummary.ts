/** Pure quit-risk summary (kept apart from quit.ts so it imports no editor/Monaco code). */
export interface QuitSummary {
  dirtyTabs: string[];
  transactionTabs: string[];
}

export function summarizeQuit(
  tabs: ReadonlyArray<{ id: string; title: string; dirty: boolean }>,
  /** undefined = no session; null = unknown count (warn like an open transaction). */
  transactionCounts: Readonly<Record<string, number | null | undefined>>,
  restoreUnsavedText: boolean,
): QuitSummary {
  return {
    dirtyTabs: restoreUnsavedText ? [] : tabs.filter((t) => t.dirty).map((t) => t.title),
    transactionTabs: tabs
      .filter((t) => {
        const n = transactionCounts[t.id];
        return n === null || (n ?? 0) > 0;
      })
      .map((t) => t.title),
  };
}
