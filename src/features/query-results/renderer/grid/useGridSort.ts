import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import type { CellValue } from '@features/query-execution/contracts';
import type { ColumnKind } from '../model/cells';
import { sortPermutation, type SortState } from '../model/sort';
import type { SortChunk, SortOrders } from '../model/sort.worker';
import SortWorker from '../model/sort.worker?worker';

const WORKER_ROWS = 50_000;
type Rows = readonly (readonly CellValue[])[];

interface SortedColumn {
  rows: Rows;
  col: number;
  orders: SortOrders;
}

export function useGridSort(
  rows: Rows,
  count: number,
  base: number,
  sort: SortState | null,
  kind: ColumnKind,
  onError: () => void,
) {
  const col = sort?.col;
  const [ready, setReady] = useState<SortedColumn | null>(null);
  const cached = ready && ready.rows === rows && ready.col === col ? ready.orders : null;
  const pending = col !== undefined && count >= WORKER_ROWS && cached?.asc.length !== count;
  const reportError = useEffectEvent(onError);

  useEffect(() => {
    if (!pending || col === undefined) return;
    let worker: Worker;
    try {
      worker = new SortWorker();
    } catch {
      reportError();
      return;
    }
    let offset = 0;
    const stop = () => {
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
    };
    const fail = () => {
      stop();
      reportError();
    };
    // Let the worker pull one bounded slice at a time so cloning a wide column can't block input.
    const send = () => {
      const values: CellValue[] = [];
      let chars = 0;
      while (offset < count && values.length < 16_384 && chars < 512_000) {
        const value = rows[offset++]![col] ?? null;
        values.push(value);
        if (typeof value === 'string') chars += value.length;
      }
      try {
        worker.postMessage({ values, kind, last: offset === count } satisfies SortChunk);
      } catch {
        fail();
      }
    };
    worker.onerror = worker.onmessageerror = fail;
    worker.onmessage = ({ data }: MessageEvent<SortOrders | null>) => {
      if (!data) return send();
      stop();
      setReady({ rows, col, orders: data });
    };
    send();
    return stop;
  }, [pending, col, count, rows, kind]);

  // Keep the streaming prefix visible until its full replacement is ready.
  const localCount = count < WORKER_ROWS ? count : pending && base < WORKER_ROWS ? base : 0;
  const local = useMemo(
    () => (sort && localCount ? sortPermutation(rows, localCount, sort, kind) : null),
    [rows, localCount, sort, kind],
  );
  const perm = sort && cached && cached.asc.length <= count ? cached[sort.dir] : local;
  return { perm, pending };
}
