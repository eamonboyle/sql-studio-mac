import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SqlStudioBridge } from '@shared/ipc/bridge';
import type { IpcResponse } from '@shared/ipc/errors';
import type { ExecutionEvent } from '../contracts';
import { cancelTab, closeTabSession, executeTab, ingestQueryEvent, setTabContext } from './api';
import { reduceExecutionEvent, useExecutionStore } from './executionStore';
import type { ExecutionState } from './types';

type Ev = ExecutionEvent;
const ev = <T extends Ev['type']>(e: Extract<Ev, { type: T }>) => e;
const ref = (executionId: string) => ({ tabId: 't1', executionId });

function stateWith(executionId: string): ExecutionState {
  return {
    sessions: {},
    byTab: {
      t1: { executionId, status: 'executing', startedAt: '', resultSets: [], messages: [], previewLimit: 10 },
    },
  };
}

function applyAll(state: ExecutionState, events: Ev[]): ExecutionState {
  return events.reduce((s, e) => reduceExecutionEvent(s, e) ?? s, state);
}

describe('reduceExecutionEvent', () => {
  it('drops events for a stale execution', () => {
    const s = stateWith('new');
    expect(
      reduceExecutionEvent(s, ev<'status'>({ ...ref('old'), type: 'status', status: 'completed' })),
    ).toBeUndefined();
    expect(
      reduceExecutionEvent(
        s,
        ev<'messages'>({ ...ref('old'), type: 'messages', messages: [{ kind: 'print', text: 'x', at: '' }] }),
      ),
    ).toBeUndefined();
  });

  it('appends row chunks in place and bumps version', () => {
    let s = applyAll(stateWith('e'), [
      { ...ref('e'), type: 'resultSet', resultIndex: 0, columns: [{ ordinal: 0, name: 'a', sqlType: 'int' }] },
      { ...ref('e'), type: 'rows', resultIndex: 0, rows: [[1], [2]], received: 2, seq: 0 },
    ]);
    const rowsArray = s.byTab.t1!.resultSets[0]!.rows;
    s = reduceExecutionEvent(s, { ...ref('e'), type: 'rows', resultIndex: 0, rows: [[3]], received: 3, seq: 1 })!;
    const rs = s.byTab.t1!.resultSets[0]!;
    expect(rs.rows).toBe(rowsArray);
    expect(rs).toMatchObject({ rows: [[1], [2], [3]], received: 3, version: 2, truncated: false, done: false });
  });

  it('tracks truncation (received > stored), done, messages and the final status', () => {
    const s = applyAll(stateWith('e'), [
      { ...ref('e'), type: 'status', status: 'receiving' },
      { ...ref('e'), type: 'batch', batchIndex: 1, batchCount: 3, startLine: 4 },
      { ...ref('e'), type: 'resultSet', resultIndex: 0, columns: [] },
      { ...ref('e'), type: 'rows', resultIndex: 0, rows: [[1]], received: 1, seq: 0 },
      { ...ref('e'), type: 'rows', resultIndex: 0, rows: [], received: 50 },
      { ...ref('e'), type: 'resultSetDone', resultIndex: 0, received: 60, stored: 1, truncated: true },
      { ...ref('e'), type: 'messages', messages: [{ kind: 'rowcount', text: '(60 rows affected)', at: '' }] },
      {
        ...ref('e'),
        type: 'messages',
        messages: [
          { kind: 'print', text: 'a', at: '' },
          { kind: 'print', text: 'b', at: '' },
        ],
      },
      { ...ref('e'), type: 'done', status: 'completed', durationMs: 12, finishedAt: 'f', rowsAffected: 0 },
      { ...ref('e'), type: 'status', status: 'executing' },
    ]);
    const t = s.byTab.t1!;
    expect(t).toMatchObject({
      status: 'completed',
      durationMs: 12,
      finishedAt: 'f',
      rowsAffected: 0,
      batchIndex: 1,
      batchCount: 3,
    });
    expect(t.resultSets[0]).toMatchObject({ received: 60, truncated: true, done: true });
    expect(t.messages.map((m) => m.text)).toEqual(['(60 rows affected)', 'a', 'b']);
    expect(t.messagesVersion).toBe(2);
  });

  it('appends message batches in place without copying the array', () => {
    const before = stateWith('e');
    const array = before.byTab.t1!.messages;
    const s = reduceExecutionEvent(before, {
      ...ref('e'),
      type: 'messages',
      messages: [{ kind: 'print', text: 'x', at: '' }],
    })!;
    expect(s.byTab.t1!.messages).toBe(array);
    expect(s.byTab.t1).not.toBe(before.byTab.t1);
  });

  it('applies context events to the tab session regardless of execution', () => {
    const s = reduceExecutionEvent(stateWith('e'), {
      ...ref('other'),
      type: 'context',
      profileId: 'p',
      database: 'master',
      transactionCount: 1,
    })!;
    expect(s.sessions.t1).toEqual({ profileId: 'p', database: 'master', transactionCount: 1, connected: true });
  });
});

describe('renderer execution API (fake preload bridge)', () => {
  let calls: Array<{ channel: string; input: unknown }>;
  let responders: Record<string, (input: unknown) => Promise<IpcResponse<unknown>>>;

  beforeEach(() => {
    calls = [];
    responders = {};
    const bridge: SqlStudioBridge = {
      platform: 'darwin',
      invoke: (channel, input) => {
        calls.push({ channel, input });
        return responders[channel]?.(input) ?? Promise.resolve({ ok: true, value: undefined });
      },
      on: () => () => undefined,
    };
    (globalThis as { sqlStudio?: SqlStudioBridge }).sqlStudio = bridge;
    useExecutionStore.setState({ byTab: {}, sessions: {} }, true);
  });
  afterEach(() => {
    delete (globalThis as { sqlStudio?: SqlStudioBridge }).sqlStudio;
  });

  it('buffers events that arrive before execute() returns, then applies only that execution', async () => {
    let resolve!: (v: IpcResponse<unknown>) => void;
    responders['query:execute'] = () => new Promise((r) => (resolve = r));
    const running = executeTab({ tabId: 't1', profileId: 'p', database: 'db', sql: 'SELECT 1' });
    expect(useExecutionStore.getState().byTab.t1).toMatchObject({
      executionId: '',
      status: 'executing',
      previewLimit: 10_000,
    });
    ingestQueryEvent({ ...ref('e1'), type: 'status', status: 'receiving' });
    ingestQueryEvent({ ...ref('stale'), type: 'status', status: 'failed' });
    ingestQueryEvent({ ...ref('e1'), type: 'resultSet', resultIndex: 0, columns: [] });
    ingestQueryEvent({ ...ref('e1'), type: 'rows', resultIndex: 0, rows: [[1]], received: 1, seq: 0 });
    resolve({ ok: true, value: { executionId: 'e1' } });
    await running;
    const t = useExecutionStore.getState().byTab.t1!;
    expect(t).toMatchObject({ executionId: 'e1', status: 'receiving' });
    expect(t.resultSets[0]!.rows).toEqual([[1]]);
    expect(calls.find((c) => c.channel === 'query:execute')!.input).toEqual({
      tabId: 't1',
      profileId: 'p',
      database: 'db',
      sql: 'SELECT 1',
      previewLimit: 10_000,
    });
    expect(calls.filter((c) => c.channel === 'query:ack').map((c) => c.input)).toEqual([
      { tabId: 't1', executionId: 'e1', seq: 0 },
    ]);
    expect(useExecutionStore.getState().sessions.t1).toMatchObject({ profileId: 'p', database: 'db' });
  });

  it('shows a rejected execute as a failed execution (never retried)', async () => {
    responders['query:execute'] = async () => ({
      ok: false,
      error: { code: 'not_connected', kind: 'connection', message: 'Dev is not connected.' },
    });
    await executeTab({ tabId: 't1', profileId: 'p', sql: 'SELECT 1' });
    const t = useExecutionStore.getState().byTab.t1!;
    expect(t).toMatchObject({ status: 'failed', error: { code: 'not_connected' } });
    expect(t.messages).toMatchObject([{ kind: 'error', text: 'Dev is not connected.' }]);
    expect(calls.filter((c) => c.channel === 'query:execute')).toHaveLength(1);
  });

  it('cancels the current execution id and ignores a second run while one is active', async () => {
    responders['query:execute'] = async () => ({ ok: true, value: { executionId: 'e1' } });
    await executeTab({ tabId: 't1', profileId: 'p', sql: 'WAITFOR DELAY' });
    await executeTab({ tabId: 't1', profileId: 'p', sql: 'SELECT 2' });
    expect(calls.filter((c) => c.channel === 'query:execute')).toHaveLength(1);
    await cancelTab('t1');
    expect(calls.find((c) => c.channel === 'query:cancel')!.input).toEqual({ tabId: 't1', executionId: 'e1' });
    expect(useExecutionStore.getState().byTab.t1!.status).toBe('cancelling');
  });

  it('closeTabSession clears tab state only when closed; setTabContext records the session', async () => {
    responders['query:closeSession'] = async () => ({ ok: true, value: { closed: false, openTransactionCount: 1 } });
    useExecutionStore.setState(stateWith('e'), true);
    expect(await closeTabSession('t1', false)).toEqual({ closed: false, openTransactionCount: 1 });
    expect(useExecutionStore.getState().byTab.t1).toBeDefined();
    responders['query:closeSession'] = async () => ({ ok: true, value: { closed: true, openTransactionCount: 1 } });
    await closeTabSession('t1', true);
    expect(useExecutionStore.getState().byTab.t1).toBeUndefined();

    responders['query:setContext'] = async () => ({
      ok: true,
      value: { connected: true, profileId: 'p', database: 'master', transactionCount: 0, spid: 52 },
    });
    await setTabContext('t1', 'p', 'master');
    expect(useExecutionStore.getState().sessions.t1).toEqual({
      profileId: 'p',
      database: 'master',
      transactionCount: 0,
      connected: true,
    });
  });
});
