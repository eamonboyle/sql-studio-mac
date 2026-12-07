/**
 * The ONLY module that talks to query-execution's renderer API (see
 * src/features/query-execution/renderer/types.ts). Everything else in the editor goes through
 * these helpers so the integration surface stays small.
 */
import { useMemo } from 'react';
import type { ExecutionStatus } from '@features/query-execution/contracts';
import {
  cancelTab,
  closeTabSession,
  executeTab,
  setTabContext,
  useExecutionStore,
  useTabExecution,
  type ExecuteRequest,
  type TabExecution,
} from '@features/query-execution/renderer';
import { IpcClientError } from '@shared/ipc/renderer/client';

export type { TabExecution };

const BUSY: ReadonlySet<ExecutionStatus> = new Set(['connecting', 'executing', 'receiving', 'cancelling']);

export function isBusyStatus(status: ExecutionStatus | undefined): boolean {
  return status !== undefined && BUSY.has(status);
}

export function tabStatus(tabId: string): ExecutionStatus | undefined {
  return useExecutionStore.getState().byTab[tabId]?.status;
}

export function useTabStatus(tabId: string | undefined): ExecutionStatus | undefined {
  return useExecutionStore((s) => (tabId ? s.byTab[tabId]?.status : undefined));
}

export function runExecution(request: ExecuteRequest): Promise<void> {
  return executeTab(request);
}

export function cancelExecution(tabId: string): Promise<void> {
  return cancelTab(tabId);
}

export function closeSession(
  tabId: string,
  force: boolean,
): Promise<{ closed: boolean; openTransactionCount: number | null }> {
  return closeTabSession(tabId, force);
}

/**
 * Points the tab's session at profile/database (USE on the same server; a different profile
 * closes the old session). Fails with code 'open_transaction' unless `force`.
 */
export async function changeSessionContext(
  tabId: string,
  profileId: string,
  database: string | undefined,
  force = false,
): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
  try {
    await setTabContext(tabId, profileId, database, force);
    return { ok: true };
  } catch (err) {
    if (err instanceof IpcClientError) return { ok: false, code: err.error.code, message: err.error.message };
    return { ok: false, code: 'internal', message: err instanceof Error ? err.message : 'Something went wrong.' };
  }
}

/** null = unknown (treat as open). */
export function sessionTransactionCount(tabId: string): number | null {
  return useExecutionStore.getState().sessions[tabId]?.transactionCount ?? 0;
}

/** Live session database (after USE) for a tab, if its session reported one. */
export function sessionDatabase(tabId: string): { profileId?: string; database?: string } | undefined {
  return useExecutionStore.getState().sessions[tabId];
}

export function subscribeSessions(
  fn: (sessions: Record<string, { profileId?: string; database?: string } | undefined>) => void,
): () => void {
  return useExecutionStore.subscribe((s, prev) => {
    if (s.sessions !== prev.sessions) fn(s.sessions);
  });
}

export interface ExecutionSummary {
  status: ExecutionStatus;
  durationMs?: number;
  startedAt: string;
  /** Rows received across result sets. */
  received: number;
  /** Rows kept for display (less than received when the preview limit truncated). */
  stored: number;
  truncated: boolean;
  resultSetCount: number;
  rowsAffected?: number;
}

export function useExecutionSummary(tabId: string | undefined): ExecutionSummary | undefined {
  const execution = useTabExecution(tabId ?? '');
  const version = execution?.resultSets.reduce((n, r) => n + r.version, 0);
  return useMemo(() => {
    if (!tabId || !execution) return undefined;
    let received = 0;
    let stored = 0;
    let truncated = false;
    for (const r of execution.resultSets) {
      received += r.received;
      stored += r.rows.length;
      truncated ||= r.truncated;
    }
    return {
      status: execution.status,
      durationMs: execution.durationMs,
      startedAt: execution.startedAt,
      received,
      stored,
      truncated,
      resultSetCount: execution.resultSets.length,
      rowsAffected: execution.rowsAffected,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `version` tracks in-place row appends
  }, [tabId, execution, version]);
}
