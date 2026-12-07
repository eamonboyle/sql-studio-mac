/**
 * Renderer execution API (see ./types.ts for the contract used by query-editor and query-results).
 * Never auto-retries: a failed execute is reported, not re-sent.
 */
import { ipc, IpcClientError } from '@shared/ipc/renderer/client';
import type { AppError } from '@shared/types';
import { useSettingsStore } from '@features/settings/renderer';
import {
  queryAck,
  queryCancel,
  queryCloseSession,
  queryEvent,
  queryExecute,
  querySetContext,
  type ExecutionEvent,
  type QuerySessionInfo,
} from '../contracts';
import { reduceExecutionEvent, useExecutionStore } from './executionStore';
import type { ExecuteRequest, TabExecution, TabSessionContext } from './types';

const TERMINAL = new Set(['completed', 'failed', 'cancelled']);

/**
 * Events that arrive while a tab's execute() call hasn't returned its executionId yet (main starts
 * streaming immediately). Replayed once the id is known; anything else is dropped.
 */
const early = new Map<string, ExecutionEvent[]>();
const starting = new Map<string, Promise<string | undefined>>();

function toAppError(err: unknown): AppError {
  if (err instanceof IpcClientError) return err.error;
  return { code: 'internal', kind: 'internal', message: 'Something went wrong. See the application log for details.' };
}

function setTab(tabId: string, exec: TabExecution | undefined): void {
  useExecutionStore.setState((s) => ({ byTab: { ...s.byTab, [tabId]: exec } }));
}

function setSession(tabId: string, session: TabSessionContext | undefined): void {
  useExecutionStore.setState((s) => ({ sessions: { ...s.sessions, [tabId]: session } }));
}

function apply(event: ExecutionEvent): void {
  const next = reduceExecutionEvent(useExecutionStore.getState(), event);
  if (next) useExecutionStore.setState(next, true);
}

/** Entry point for every 'query:event' (exported for tests). */
export function ingestQueryEvent(event: ExecutionEvent): void {
  if (event.type === 'rows' && event.seq !== undefined) {
    const { tabId, executionId, seq } = event;
    void ipc.invoke(queryAck, { tabId, executionId, seq }).catch(() => undefined);
  }
  const current = useExecutionStore.getState().byTab[event.tabId];
  if (current && current.executionId === '' && event.type !== 'context') {
    const buffer = early.get(event.tabId);
    if (buffer) buffer.push(event);
    return;
  }
  apply(event);
}

/** Subscribe once from App bootstrap. Returns the unsubscribe function. */
export function subscribeQueryEvents(): () => void {
  return ipc.on(queryEvent, ingestQueryEvent);
}

function previewLimit(): number {
  return useSettingsStore.getState().settings.previewRowLimit;
}

/**
 * Runs `req.sql` in the tab's session. Production confirmation is the caller's job. Resolves once
 * main accepted the execution; progress arrives through the store. Rejections from main (busy,
 * not_connected, open_transaction...) are shown as a failed execution, never retried. Ignored
 * while the tab's current execution is still running (cancel it first).
 */
export async function executeTab(req: ExecuteRequest): Promise<void> {
  const { tabId } = req;
  const running = useExecutionStore.getState().byTab[tabId];
  // One execution per tab: main would reject it as 'busy'; keep the running one's state intact.
  if (running && !TERMINAL.has(running.status)) return;
  const limit = previewLimit();
  const startedAt = new Date().toISOString();
  setTab(tabId, {
    executionId: '',
    status: 'executing',
    startedAt,
    resultSets: [],
    messages: [],
    previewLimit: limit,
  });
  early.set(tabId, []);
  const promise = ipc
    .invoke(queryExecute, {
      tabId,
      profileId: req.profileId,
      ...(req.database ? { database: req.database } : {}),
      sql: req.sql,
      ...(req.selection ? { selection: req.selection } : {}),
      previewLimit: limit,
    })
    .then(
      ({ executionId }) => {
        const buffered = early.get(tabId) ?? [];
        early.delete(tabId);
        const previous = useExecutionStore.getState().sessions[tabId];
        const sameProfile = previous?.profileId === req.profileId;
        setSession(tabId, {
          profileId: req.profileId,
          database: req.database ?? (sameProfile ? previous.database : undefined),
          transactionCount: sameProfile ? previous.transactionCount : 0,
          ...(sameProfile && previous.connected !== undefined ? { connected: previous.connected } : {}),
        });
        const current = useExecutionStore.getState().byTab[tabId];
        if (current && current.executionId === '') setTab(tabId, { ...current, executionId });
        for (const e of buffered) if (e.executionId === executionId) apply(e);
        return executionId;
      },
      (err: unknown) => {
        early.delete(tabId);
        const error = toAppError(err);
        const now = new Date();
        const current = useExecutionStore.getState().byTab[tabId];
        if (current && current.executionId === '') {
          setTab(tabId, {
            ...current,
            executionId: `rejected-${now.getTime()}`,
            status: 'failed',
            finishedAt: now.toISOString(),
            durationMs: 0,
            error,
            messages: [{ kind: 'error', text: error.message, at: now.toISOString() }],
          });
        }
        return undefined;
      },
    );
  starting.set(tabId, promise);
  try {
    await promise;
  } finally {
    if (starting.get(tabId) === promise) starting.delete(tabId);
  }
}

/** Cancels the tab's current execution (if it is still running). */
export async function cancelTab(tabId: string): Promise<void> {
  let current = useExecutionStore.getState().byTab[tabId];
  if (!current || TERMINAL.has(current.status)) return;
  if (current.executionId === '') {
    await starting.get(tabId);
    current = useExecutionStore.getState().byTab[tabId];
    if (!current || TERMINAL.has(current.status) || current.executionId === '') return;
  }
  const { executionId } = current;
  if (current.status !== 'cancelling') setTab(tabId, { ...current, status: 'cancelling' });
  try {
    await ipc.invoke(queryCancel, { tabId, executionId });
  } catch {
    // The done event (or the session's own error) reports the outcome.
  }
}

/**
 * Closes the tab's session. With open transactions and `force` false nothing is closed and the
 * count is returned so the caller can warn. Closing never commits (the server rolls back).
 */
export async function closeTabSession(
  tabId: string,
  force: boolean,
): Promise<{ closed: boolean; openTransactionCount: number | null }> {
  const result = await ipc.invoke(queryCloseSession, { tabId, force });
  if (result.closed) {
    useExecutionStore.setState((s) => {
      const byTab = { ...s.byTab };
      const sessions = { ...s.sessions };
      delete byTab[tabId];
      delete sessions[tabId];
      return { byTab, sessions };
    });
    early.delete(tabId);
  }
  return result;
}

/**
 * Changes the tab's connection/database (ADR 0008). Throws IpcClientError with code
 * 'open_transaction' when switching profile with @@TRANCOUNT > 0 and `force` is not set.
 */
export async function setTabContext(
  tabId: string,
  profileId: string,
  database?: string,
  force?: boolean,
): Promise<QuerySessionInfo> {
  const info = await ipc.invoke(querySetContext, {
    tabId,
    profileId,
    ...(database ? { database } : {}),
    ...(force ? { force } : {}),
  });
  setSession(tabId, {
    profileId: info.profileId ?? profileId,
    database: info.database ?? database,
    transactionCount: info.transactionCount,
    connected: info.connected,
  });
  return info;
}

export function useTabExecution(tabId: string | undefined): TabExecution | undefined {
  return useExecutionStore((s) => (tabId ? s.byTab[tabId] : undefined));
}

export function useTabSession(tabId: string | undefined): TabSessionContext | undefined {
  return useExecutionStore((s) => (tabId ? s.sessions[tabId] : undefined));
}
