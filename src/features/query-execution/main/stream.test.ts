import { describe, expect, it } from 'vitest';
import {
  ResultStream,
  SharedMemoryBudget,
  estimateRowBytes,
  type BudgetLimit,
  type EventBody,
  type TimerApi,
} from './stream';
import type { TediousColumnMetadata } from './convert';

function fakeTimers() {
  let next = 1;
  const pending = new Map<number, { fn: () => void; ms: number }>();
  const api: TimerApi = {
    set: (fn, ms) => {
      const id = next++;
      pending.set(id, { fn, ms });
      return id;
    },
    clear: (h) => {
      pending.delete(h as number);
    },
  };
  return {
    api,
    pending,
    /** Fire every timer with exactly `ms` delay. */
    fire(ms: number) {
      for (const [id, t] of [...pending]) {
        if (t.ms === ms) {
          pending.delete(id);
          t.fn();
        }
      }
    },
  };
}

const INT: TediousColumnMetadata = { colName: 'id', type: { name: 'Int' } };
const TEXT: TediousColumnMetadata = { colName: 'name', type: { name: 'NVarChar' }, dataLength: 100 };
const row = (id: number, name = `n${id}`) => [{ value: id }, { value: name }];

function setup(opts: Partial<ConstructorParameters<typeof ResultStream>[0]> = {}) {
  const events: EventBody[] = [];
  const timers = fakeTimers();
  const control = {
    paused: 0,
    resumed: 0,
    pause() {
      this.paused++;
    },
    resume() {
      this.resumed++;
    },
  };
  const stream = new ResultStream({ previewLimit: 10_000, emit: (e) => events.push(e), timers: timers.api, ...opts });
  stream.attachFlowControl(control);
  const rows = () => events.filter((e): e is Extract<EventBody, { type: 'rows' }> => e.type === 'rows');
  return { events, timers, control, stream, rows };
}

describe('ResultStream batching', () => {
  it('emits resultSet, flushes every 1000 rows and on done; never one event per row', () => {
    const { stream, events, rows } = setup();
    stream.beginResultSet([INT, TEXT]);
    for (let i = 1; i <= 2500; i++) stream.addRow(row(i));
    expect(rows().map((e) => e.rows.length)).toEqual([1000, 1000]);
    stream.endResultSet();
    expect(rows().map((e) => [e.rows.length, e.received, e.seq])).toEqual([
      [1000, 1000, 0],
      [1000, 2000, 1],
      [500, 2500, 2],
    ]);
    expect(events[0]).toMatchObject({ type: 'resultSet', resultIndex: 0, columns: [{ name: 'id' }, { name: 'name' }] });
    expect(events.at(-1)).toEqual({
      type: 'resultSetDone',
      resultIndex: 0,
      received: 2500,
      stored: 2500,
      truncated: false,
    });
    expect(stream.results[0]!.rows[2499]).toEqual([2500, 'n2500']);
  });

  it('flushes a partial batch after the interval', () => {
    const { stream, timers, rows } = setup();
    stream.beginResultSet([INT]);
    stream.addRow([{ value: 1 }]);
    stream.addRow([{ value: 2 }]);
    expect(rows()).toHaveLength(0);
    expect([...timers.pending.values()].map((t) => t.ms)).toEqual([50]);
    timers.fire(50);
    expect(rows().map((e) => e.rows)).toEqual([[[1], [2]]]);
  });

  it('flushes early when a batch exceeds the byte cap', () => {
    // Each row is ~6 KB (UTF-16 estimate).
    const { stream, rows } = setup({ maxBatchBytes: 15_000 });
    stream.beginResultSet([TEXT]);
    for (let i = 0; i < 2; i++) stream.addRow([{ value: 'x'.repeat(3000) }]);
    expect(rows()).toHaveLength(0);
    stream.addRow([{ value: 'x'.repeat(3000) }]);
    expect(rows().map((e) => e.rows.length)).toEqual([3]);
  });

  it('keeps counting beyond the preview limit with progress-only events and marks truncated', () => {
    const { stream, timers, rows, events } = setup({ previewLimit: 3 });
    stream.beginResultSet([INT]);
    for (let i = 1; i <= 10; i++) stream.addRow([{ value: i }]);
    timers.fire(50);
    for (let i = 11; i <= 12; i++) stream.addRow([{ value: i }]);
    stream.endResultSet();
    expect(rows().map((e) => [e.rows.length, e.received])).toEqual([
      [3, 10],
      [0, 12],
    ]);
    expect(rows()[1]!.seq).toBeUndefined();
    expect(events.at(-1)).toMatchObject({ type: 'resultSetDone', received: 12, stored: 3, truncated: true });
    expect(stream.results[0]).toMatchObject({ received: 12, truncated: true, done: true });
  });

  it('stops storing at the memory budget (per execution) and reports it once', () => {
    let exceeded = 0;
    const rowBytes = estimateRowBytes([1]);
    const { stream } = setup({
      memoryBudgetBytes: rowBytes * 5,
      onBudgetExceeded: (limit) => {
        expect(limit).toBe('execution');
        exceeded++;
      },
    });
    stream.beginResultSet([INT]);
    for (let i = 0; i < 3; i++) stream.addRow([{ value: i }]);
    stream.beginResultSet([INT]);
    for (let i = 0; i < 5; i++) stream.addRow([{ value: i }]);
    stream.endResultSet();
    expect(stream.results.map((r) => [r.rows.length, r.received, r.truncated])).toEqual([
      [3, 3, false],
      [2, 5, true],
    ]);
    expect(exceeded).toBe(1);
  });

  it('stops storing when the budget shared by all executions is used up, and frees it on release', () => {
    const rowBytes = estimateRowBytes([1]);
    const shared = new SharedMemoryBudget(rowBytes * 5);
    const limits: BudgetLimit[] = [];
    const a = setup({ sharedBudget: shared, onBudgetExceeded: (l) => limits.push(l) }).stream;
    const b = setup({ sharedBudget: shared, onBudgetExceeded: (l) => limits.push(l) }).stream;
    a.beginResultSet([INT]);
    for (let i = 0; i < 3; i++) a.addRow([{ value: i }]);
    b.beginResultSet([INT]);
    for (let i = 0; i < 4; i++) b.addRow([{ value: i }]);
    expect(b.results[0]).toMatchObject({ received: 4, truncated: true });
    expect(b.results[0]!.rows).toHaveLength(2);
    expect(limits).toEqual(['global']);
    expect(shared.usedBytes).toBe(rowBytes * 5);
    a.releaseStorage();
    a.releaseStorage();
    expect(shared.usedBytes).toBe(rowBytes * 2);
    const c = setup({ sharedBudget: shared }).stream;
    c.beginResultSet([INT]);
    for (let i = 0; i < 3; i++) c.addRow([{ value: i }]);
    expect(c.results[0]!.truncated).toBe(false);
  });

  it('beginning a new result set closes the previous one', () => {
    const { stream, events } = setup();
    stream.beginResultSet([INT]);
    stream.addRow([{ value: 1 }]);
    stream.beginResultSet([TEXT]);
    expect(events.map((e) => e.type)).toEqual(['resultSet', 'rows', 'resultSetDone', 'resultSet']);
  });
});

describe('ResultStream backpressure', () => {
  it('pauses after maxInFlight unacknowledged batches and resumes once half are acked', () => {
    const { stream, control, rows } = setup({ maxBatchRows: 1, maxInFlight: 4 });
    stream.beginResultSet([INT]);
    for (let i = 0; i < 4; i++) stream.addRow([{ value: i }]);
    expect(control.paused).toBe(1);
    expect(stream.isPaused).toBe(true);
    stream.ack(0);
    expect(control.resumed).toBe(0);
    stream.ack(1);
    expect(control.resumed).toBe(1);
    expect(stream.isPaused).toBe(false);
    expect(rows().map((e) => e.seq)).toEqual([0, 1, 2, 3]);
  });

  it('resumes and disables flow control if the renderer never acks (watchdog)', () => {
    const { stream, control, timers } = setup({ maxBatchRows: 1, maxInFlight: 2, ackWatchdogMs: 30_000 });
    stream.beginResultSet([INT]);
    stream.addRow([{ value: 1 }]);
    stream.addRow([{ value: 2 }]);
    expect(control.paused).toBe(1);
    timers.fire(30_000);
    expect(control.resumed).toBe(1);
    for (let i = 0; i < 10; i++) stream.addRow([{ value: i }]);
    expect(control.paused).toBe(1);
  });

  it('dispose releases a paused request', () => {
    const { stream, control } = setup({ maxBatchRows: 1, maxInFlight: 1 });
    stream.beginResultSet([INT]);
    stream.addRow([{ value: 1 }]);
    expect(control.paused).toBe(1);
    stream.dispose();
    expect(control.resumed).toBe(1);
  });
});
