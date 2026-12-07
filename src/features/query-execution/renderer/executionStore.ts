/**
 * Per-tab execution store (renderer). `reduceExecutionEvent` is the pure reducer applied to every
 * 'query:event'; events for an execution that is not the tab's current one are dropped.
 */
import { create } from 'zustand';
import type { ExecutionEvent } from '../contracts';
import type { ExecutionState, ResultSetState, TabExecution } from './types';

export const useExecutionStore = create<ExecutionState>(() => ({ byTab: {}, sessions: {} }));

const TERMINAL = new Set(['completed', 'failed', 'cancelled']);

function withResultSet(exec: TabExecution, index: number, next: ResultSetState): TabExecution {
  const resultSets = exec.resultSets.slice();
  resultSets[index] = next;
  return { ...exec, resultSets };
}

function applyToExecution(exec: TabExecution, e: ExecutionEvent): TabExecution | undefined {
  switch (e.type) {
    case 'status':
      if (TERMINAL.has(exec.status)) return undefined;
      return { ...exec, status: e.status };
    case 'batch':
      return { ...exec, batchIndex: e.batchIndex, batchCount: e.batchCount };
    case 'resultSet':
      return withResultSet(exec, e.resultIndex, {
        resultIndex: e.resultIndex,
        columns: e.columns,
        rows: [],
        received: 0,
        done: false,
        truncated: false,
        version: 0,
      });
    case 'rows': {
      const rs = exec.resultSets[e.resultIndex];
      if (!rs) return undefined;
      // Append in place (no O(n²) copying); `version` tells subscribers something changed.
      for (const row of e.rows) rs.rows.push(row);
      return withResultSet(exec, e.resultIndex, {
        ...rs,
        received: e.received,
        truncated: e.received > rs.rows.length,
        version: rs.version + 1,
      });
    }
    case 'resultSetDone': {
      const rs = exec.resultSets[e.resultIndex];
      if (!rs) return undefined;
      return withResultSet(exec, e.resultIndex, {
        ...rs,
        received: e.received,
        truncated: e.truncated,
        done: true,
        version: rs.version + 1,
      });
    }
    case 'messages':
      // Append in place like rows: copying the array per batch is O(n²) for chatty procedures.
      for (const m of e.messages) exec.messages.push(m);
      return { ...exec, messagesVersion: (exec.messagesVersion ?? 0) + 1 };
    case 'done':
      return {
        ...exec,
        status: e.status,
        finishedAt: e.finishedAt,
        durationMs: e.durationMs,
        ...(e.rowsAffected !== undefined ? { rowsAffected: e.rowsAffected } : {}),
        ...(e.error ? { error: e.error } : {}),
      };
    case 'context':
      return undefined;
  }
}

/** Returns the next state, or undefined when the event changes nothing (stale or irrelevant). */
export function reduceExecutionEvent(state: ExecutionState, e: ExecutionEvent): ExecutionState | undefined {
  if (e.type === 'context') {
    // Session state is authoritative and ordered per tab; apply it whichever execution carried it.
    return {
      ...state,
      sessions: {
        ...state.sessions,
        [e.tabId]: {
          profileId: e.profileId,
          database: e.database || state.sessions[e.tabId]?.database,
          transactionCount: e.transactionCount,
          connected: e.connected ?? true,
        },
      },
    };
  }
  const exec = state.byTab[e.tabId];
  if (!exec || exec.executionId !== e.executionId) return undefined;
  const next = applyToExecution(exec, e);
  if (!next) return undefined;
  return { ...state, byTab: { ...state.byTab, [e.tabId]: next } };
}
