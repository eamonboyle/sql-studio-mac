/**
 * Per-execution result streaming: converts rows, applies the preview limit and the memory budget,
 * batches rows into 'rows' events (≤ flushIntervalMs / maxBatchRows / maxBatchBytes) and applies
 * ack-based backpressure (pause the tedious request while too many row batches are unacknowledged).
 *
 * Pure apart from the injected timer; unit-tested in stream.test.ts.
 */
import type { CellValue, ColumnInfo, ExecutionEvent } from '../contracts';
import { createConverter, describeColumn, type Converter, type TediousColumnMetadata } from './convert';

type Distribute<T> = T extends unknown ? Omit<T, 'tabId' | 'executionId'> : never;
/** An ExecutionEvent without its { tabId, executionId } envelope. */
export type EventBody = Distribute<ExecutionEvent>;

export interface StoredResult {
  columns: ColumnInfo[];
  /** Stored (preview) rows; bounded by previewLimit and the memory budget. */
  rows: CellValue[][];
  received: number;
  truncated: boolean;
  done: boolean;
}

export interface FlowControl {
  pause(): void;
  resume(): void;
}

export interface TimerApi {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const realTimers: TimerApi = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/** Stored-rows budget shared by every execution in the process (all tabs). */
export class SharedMemoryBudget {
  private used = 0;
  constructor(readonly limitBytes: number) {}

  get usedBytes(): number {
    return this.used;
  }

  tryReserve(bytes: number): boolean {
    if (this.used + bytes > this.limitBytes) return false;
    this.used += bytes;
    return true;
  }

  release(bytes: number): void {
    this.used = Math.max(0, this.used - bytes);
  }
}

export type BudgetLimit = 'execution' | 'global';

export interface StreamOptions {
  previewLimit: number;
  emit(event: EventBody): void;
  flushIntervalMs?: number;
  maxBatchRows?: number;
  maxBatchBytes?: number;
  /** Approximate bytes of stored rows per execution before storing stops (truncated). */
  memoryBudgetBytes?: number;
  /** Cross-execution budget (all tabs); storing stops when it is exhausted. */
  sharedBudget?: SharedMemoryBudget;
  /** Unacknowledged row batches before the request is paused. */
  maxInFlight?: number;
  /** Paused this long without any ack -> resume and stop flow control (renderer gone/wedged). */
  ackWatchdogMs?: number;
  timers?: TimerApi;
  /** Called once when a decimal value could only be shown approximately. */
  onLossyColumn?(column: ColumnInfo): void;
  /** Called once when a memory budget stops row storage, with the limit that applied. */
  onBudgetExceeded?(limit: BudgetLimit): void;
}

export const DEFAULT_FLUSH_INTERVAL_MS = 50;
export const DEFAULT_MAX_BATCH_ROWS = 1000;
export const DEFAULT_MAX_BATCH_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MEMORY_BUDGET_BYTES = 256 * 1024 * 1024;
export const DEFAULT_GLOBAL_MEMORY_BUDGET_BYTES = 1024 * 1024 * 1024;
export const DEFAULT_MAX_IN_FLIGHT = 4;
export const DEFAULT_ACK_WATCHDOG_MS = 30_000;

const ROW_OVERHEAD_BYTES = 40;

export function estimateRowBytes(row: readonly CellValue[]): number {
  let bytes = ROW_OVERHEAD_BYTES;
  for (const v of row) bytes += typeof v === 'string' ? 16 + v.length * 2 : 8;
  return bytes;
}

interface ActiveResult {
  index: number;
  stored: StoredResult;
  converters: Converter[];
}

interface ColumnValue {
  value: unknown;
}

export class ResultStream {
  readonly results: StoredResult[] = [];
  /** Rows not yet sent in a 'rows' event (always a suffix of the active result's stored rows). */
  private pending: CellValue[][] = [];
  private pendingBytes = 0;
  /** received count last reported for the active result. */
  private reportedReceived = 0;
  private active: ActiveResult | undefined;
  private timer: unknown;
  private storedBytes = 0;
  private budgetExceeded = false;
  private seq = 0;
  private acked = -1;
  private paused = false;
  private flowControl: FlowControl | undefined;
  private flowControlDisabled = false;
  private watchdog: unknown;
  private rowsEvents = 0;
  private readonly lossyReported = new Set<string>();
  private readonly o: Required<Omit<StreamOptions, 'onLossyColumn' | 'onBudgetExceeded' | 'sharedBudget'>> &
    Pick<StreamOptions, 'onLossyColumn' | 'onBudgetExceeded' | 'sharedBudget'>;
  private released = false;

  constructor(options: StreamOptions) {
    this.o = {
      flushIntervalMs: DEFAULT_FLUSH_INTERVAL_MS,
      maxBatchRows: DEFAULT_MAX_BATCH_ROWS,
      maxBatchBytes: DEFAULT_MAX_BATCH_BYTES,
      memoryBudgetBytes: DEFAULT_MEMORY_BUDGET_BYTES,
      maxInFlight: DEFAULT_MAX_IN_FLIGHT,
      ackWatchdogMs: DEFAULT_ACK_WATCHDOG_MS,
      timers: realTimers,
      ...options,
    };
  }

  /** Number of 'rows' events emitted (for tests and logging). */
  get rowsEventCount(): number {
    return this.rowsEvents;
  }

  /** Approximate bytes of rows this stream stores (and holds in the shared budget). */
  get storedByteCount(): number {
    return this.storedBytes;
  }

  /** Gives the stored rows' bytes back to the shared budget (the rows are being dropped). Idempotent. */
  releaseStorage(): void {
    if (this.released) return;
    this.released = true;
    this.o.sharedBudget?.release(this.storedBytes);
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /** The current tedious request (set per batch); paused/resumed for backpressure. */
  attachFlowControl(control: FlowControl | undefined): void {
    this.flowControl = control;
    if (control && this.paused) control.pause();
  }

  get inResultSet(): boolean {
    return this.active !== undefined;
  }

  beginResultSet(metadata: readonly TediousColumnMetadata[]): void {
    if (this.active) this.endResultSet();
    const index = this.results.length;
    const columns = metadata.map((m, i) => describeColumn(m, i));
    const stored: StoredResult = { columns, rows: [], received: 0, truncated: false, done: false };
    this.results.push(stored);
    const converters = columns.map((c) =>
      createConverter(c, () => {
        const key = `${index}:${c.ordinal}`;
        if (this.lossyReported.has(key)) return;
        this.lossyReported.add(key);
        this.o.onLossyColumn?.(c);
      }),
    );
    this.active = { index, stored, converters };
    this.reportedReceived = 0;
    this.o.emit({ type: 'resultSet', resultIndex: index, columns });
  }

  addRow(values: readonly ColumnValue[]): void {
    const active = this.active;
    if (!active) return;
    const stored = active.stored;
    stored.received += 1;
    if (stored.rows.length < this.o.previewLimit && !this.budgetExceeded) {
      const row: CellValue[] = new Array(values.length);
      for (let i = 0; i < values.length; i++) {
        const conv = active.converters[i];
        row[i] = conv ? conv(values[i]?.value) : null;
      }
      const bytes = estimateRowBytes(row);
      const limit: BudgetLimit | undefined =
        this.storedBytes + bytes > this.o.memoryBudgetBytes
          ? 'execution'
          : this.released || (this.o.sharedBudget && !this.o.sharedBudget.tryReserve(bytes))
            ? 'global'
            : undefined;
      if (limit) {
        this.budgetExceeded = true;
        stored.truncated = true;
        this.o.onBudgetExceeded?.(limit);
      } else {
        this.storedBytes += bytes;
        stored.rows.push(row);
        this.pending.push(row);
        this.pendingBytes += bytes;
      }
    } else {
      stored.truncated = true;
    }
    if (this.pending.length >= this.o.maxBatchRows || this.pendingBytes >= this.o.maxBatchBytes) this.flush();
    else this.arm();
  }

  endResultSet(): void {
    const active = this.active;
    if (!active) return;
    this.flush();
    active.stored.done = true;
    this.active = undefined;
    this.o.emit({
      type: 'resultSetDone',
      resultIndex: active.index,
      received: active.stored.received,
      stored: active.stored.rows.length,
      truncated: active.stored.truncated,
    });
  }

  /** Sends buffered rows (or a progress-only update) for the active result set. */
  flush(): void {
    this.disarm();
    const active = this.active;
    if (!active) return;
    const received = active.stored.received;
    if (this.pending.length === 0 && received === this.reportedReceived) return;
    const rows = this.pending;
    this.pending = [];
    this.pendingBytes = 0;
    this.reportedReceived = received;
    this.rowsEvents += 1;
    if (rows.length > 0) {
      const seq = this.seq++;
      this.o.emit({ type: 'rows', resultIndex: active.index, rows, received, seq });
      this.checkPressure();
    } else {
      this.o.emit({ type: 'rows', resultIndex: active.index, rows, received });
    }
  }

  /** Renderer processed every rows event up to and including `seq`. */
  ack(seq: number): void {
    if (seq > this.acked) this.acked = seq;
    if (this.paused && this.inFlight() <= Math.floor(this.o.maxInFlight / 2)) this.resumeFlow();
  }

  /** Stop timers and release flow control (execution finished or cancelled). */
  dispose(): void {
    this.flush();
    this.disarm();
    this.clearWatchdog();
    if (this.paused) this.resumeFlow();
    this.flowControl = undefined;
  }

  private inFlight(): number {
    return this.seq - 1 - this.acked;
  }

  private checkPressure(): void {
    if (this.flowControlDisabled || this.paused) return;
    if (this.inFlight() >= this.o.maxInFlight) {
      this.paused = true;
      this.flowControl?.pause();
      this.watchdog = this.o.timers.set(() => {
        this.watchdog = undefined;
        this.flowControlDisabled = true;
        this.resumeFlow();
      }, this.o.ackWatchdogMs);
    }
  }

  private resumeFlow(): void {
    this.clearWatchdog();
    this.paused = false;
    this.flowControl?.resume();
  }

  private clearWatchdog(): void {
    if (this.watchdog !== undefined) this.o.timers.clear(this.watchdog);
    this.watchdog = undefined;
  }

  private arm(): void {
    if (this.timer === undefined) {
      this.timer = this.o.timers.set(() => {
        this.timer = undefined;
        this.flush();
      }, this.o.flushIntervalMs);
    }
  }

  private disarm(): void {
    if (this.timer !== undefined) this.o.timers.clear(this.timer);
    this.timer = undefined;
  }
}
