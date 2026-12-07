import type { ReactNode } from 'react';
import { cn } from '@shared/ui';

export interface GridColumn<T> {
  key: string;
  label: string;
  cell: (row: T) => ReactNode;
  /** CSS width (e.g. 120 or '20%'). */
  width?: number | string;
  mono?: boolean;
  /** Full text for truncated cells. */
  title?: (row: T) => string | undefined;
  align?: 'left' | 'center' | 'right';
}

/** Dense read-only table for small metadata lists (not the results grid). */
export function Grid<T>({
  columns,
  rows,
  rowKey,
  empty,
  testId,
  minWidth,
}: {
  columns: ReadonlyArray<GridColumn<T>>;
  rows: readonly T[];
  rowKey: (row: T, index: number) => string;
  empty: string;
  testId?: string;
  /** Scroll horizontally below this width instead of crushing columns. */
  minWidth?: number;
}) {
  if (rows.length === 0) return <p className="px-3 py-3 text-sm text-tertiary">{empty}</p>;
  return (
    <table className="w-full table-fixed border-collapse text-sm" style={{ minWidth }} data-testid={testId}>
      <colgroup>
        {columns.map((c) => (
          <col key={c.key} style={c.width !== undefined ? { width: c.width } : undefined} />
        ))}
      </colgroup>
      <thead className="sticky top-0 z-10 bg-surface">
        <tr className="h-6 border-b border-default text-left">
          {columns.map((c) => (
            <th
              key={c.key}
              scope="col"
              className={cn(
                'truncate px-2 text-xs font-medium text-secondary first:pl-3',
                c.align === 'center' && 'text-center',
                c.align === 'right' && 'text-right',
              )}
            >
              {c.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          <tr key={rowKey(row, i)} className="h-[22px] border-b border-subtle hover:bg-hover">
            {columns.map((c) => (
              <td
                key={c.key}
                title={c.title?.(row)}
                className={cn(
                  'truncate px-2 align-middle first:pl-3',
                  c.mono && 'font-mono text-xs',
                  c.align === 'center' && 'text-center',
                  c.align === 'right' && 'text-right tabular-nums',
                )}
              >
                {c.cell(row)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Muted em dash for "not applicable". */
export const None = () => <span className="text-disabled">—</span>;
