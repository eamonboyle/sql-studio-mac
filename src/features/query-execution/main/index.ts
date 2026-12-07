/**
 * query-execution - main process entry. Registered from src/app/main/ipc.ts.
 *
 * One dedicated tedious connection (QuerySession) per query tab, GO batch splitting, streamed
 * ExecutionEvents sent to the requesting window only, cancellation and cleanup on shutdown.
 * Never auto-retries user SQL. Never logs SQL text or row data. See ../README.md.
 */
import type { WebContents } from 'electron';
import type { MainContext } from '@app/main/context';
import { getConnectionManager } from '@features/connections/main';
import {
  queryAck,
  queryCancel,
  queryCloseSession,
  queryEvent,
  queryExecute,
  querySetContext,
  type ExecutionEvent,
} from '../contracts';
import { QueryExecutionService, type ExecutionFinishedInfo, type ExecutionResultSet } from './service';
import type { EventSink } from './session';

export { QueryExecutionService } from './service';
export type { ExecutionFinishedInfo, ExecutionResultSet, QueryExecutionServiceDeps } from './service';
export type { EventSink, QueryConnectionSource } from './session';
export { convertValue, describeColumn } from './convert';

let service: QueryExecutionService | undefined;
const finishedListeners = new Set<(info: ExecutionFinishedInfo) => void>();

/** Called after every execution finishes (completed, failed or cancelled). Works before registration. */
export function onExecutionFinished(listener: (info: ExecutionFinishedInfo) => void): () => void {
  finishedListeners.add(listener);
  return () => finishedListeners.delete(listener);
}

/**
 * Stored (preview) rows of a tab's LATEST execution, for exports. Only the latest execution per tab
 * is kept; it is released when the tab runs again or its session closes. Undefined when
 * `executionId` is no longer the latest (or before registration).
 */
export function getExecutionResults(tabId: string, executionId: string): ExecutionResultSet[] | undefined {
  return service?.getExecutionResults(tabId, executionId);
}

function senderSink(sender: WebContents): EventSink {
  return (event: ExecutionEvent) => {
    if (!sender.isDestroyed()) sender.send(queryEvent.channel, event);
  };
}

export function registerQueryExecutionIpc(ctx: MainContext): void {
  const svc = new QueryExecutionService({ connections: getConnectionManager(), log: ctx.log });
  service = svc;
  svc.onFinished((info) => finishedListeners.forEach((l) => l(info)));
  ctx.onShutdown(() => svc.closeAll());

  // A reloaded (or closed) window loses its executions: no renderer can show, ack or cancel them, and the tab
  // would stay 'busy' until the query ended. Cancel them (sessions, temp tables and transactions stay).
  const tabSenders = new Map<string, WebContents>();
  const watched = new WeakSet<WebContents>();
  const cancelFor = (sender: WebContents) => {
    const tabIds = [...tabSenders].filter(([, s]) => s === sender).map(([tabId]) => tabId);
    for (const tabId of tabIds) tabSenders.delete(tabId);
    void svc.cancelTabs(tabIds);
  };
  const watch = (tabId: string, sender: WebContents) => {
    tabSenders.set(tabId, sender);
    if (watched.has(sender)) return;
    watched.add(sender);
    sender.on('did-navigate', () => cancelFor(sender));
    sender.once('destroyed', () => cancelFor(sender));
  };

  ctx.handle(queryExecute, (input, { sender }) => {
    watch(input.tabId, sender);
    return svc.execute(input, senderSink(sender));
  });
  ctx.handle(queryCancel, ({ tabId, executionId }) => svc.cancel(tabId, executionId));
  ctx.handle(queryAck, ({ tabId, executionId, seq }) => svc.ack(tabId, executionId, seq));
  ctx.handle(queryCloseSession, ({ tabId, force }) => svc.closeSession(tabId, force));
  ctx.handle(querySetContext, ({ tabId, profileId, database, force }) =>
    svc.setContext(tabId, profileId, database, force ?? false),
  );
}
