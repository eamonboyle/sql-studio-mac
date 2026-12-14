import type { CellValue } from '@features/query-execution/contracts';
import type { ColumnKind } from './cells';
import { sortBothDirections } from './sort';

export interface SortChunk {
  values: CellValue[];
  kind: ColumnKind;
  last: boolean;
}

export type SortOrders = ReturnType<typeof sortBothDirections>;

const column: CellValue[] = [];
self.onmessage = ({ data }: MessageEvent<SortChunk>) => {
  for (const value of data.values) column.push(value);
  if (!data.last) {
    self.postMessage(null);
    return;
  }
  const orders = sortBothDirections(column, data.kind);
  self.postMessage(orders, { transfer: [orders.asc.buffer, orders.desc.buffer] });
};
