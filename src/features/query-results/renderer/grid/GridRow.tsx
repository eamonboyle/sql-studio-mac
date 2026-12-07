import { memo, type ReactNode } from 'react';
import type { VirtualItem } from '@tanstack/react-virtual';
import type { CellValue } from '@features/query-execution/contracts';
import { cn } from '@shared/ui';
import { cellText, displaySegments, isNumericCell, type ColumnKind } from '../model/cells';
import { cellMatches } from '../model/search';
import { parseRowSelectionKey } from '../model/selection';

export interface GridRowProps {
  displayRow: number;
  /** 1-based original row number (stays with the row when sorted locally). */
  rowNumber: number;
  row: readonly CellValue[];
  top: number;
  height: number;
  width: number;
  gutterWidth: number;
  columns: readonly VirtualItem[];
  kinds: readonly ColumnKind[];
  /** rowSelectionKey(): '' or "l-r,l-r". A string so memo compares cheaply. */
  selection: string;
  /** Column of the active cell when it is in this row, else -1. */
  activeCol: number;
  /** Normalised find query ('' when find is closed). */
  query: string;
  /** Column of the current find match when it is in this row, else -1. */
  currentMatchCol: number;
}

function inSpans(spans: [number, number][], col: number): boolean {
  for (const [l, r] of spans) if (col >= l && col <= r) return true;
  return false;
}

export function CellContent({ value, kind }: { value: CellValue; kind: ColumnKind }): ReactNode {
  if (value === null) return <span className="text-tertiary italic">NULL</span>;
  const text = cellText(value);
  if (kind === 'binary') return <span className="text-secondary">{displaySegments(text).text}</span>;
  const { segments, text: shown } = displaySegments(text);
  if (!segments) return shown;
  return segments.map((s, i) =>
    s.glyph ? (
      <span key={i} className="px-px text-tertiary">
        {s.text}
      </span>
    ) : (
      s.text
    ),
  );
}

/**
 * One virtual row. Memoised on primitive/stable props: appending rows elsewhere, or moving the
 * selection in other rows, does not re-render it.
 */
export const GridRow = memo(function GridRow(props: GridRowProps) {
  const { displayRow, row, columns, kinds, selection, activeCol, query, currentMatchCol } = props;
  const spans = parseRowSelectionKey(selection);
  const rowSelected = spans.length > 0;
  return (
    <div
      role="row"
      aria-rowindex={displayRow + 2}
      className="absolute left-0"
      style={{ top: props.top, height: props.height, width: props.width }}
    >
      <div
        role="rowheader"
        data-gutter={displayRow}
        className={cn(
          'sticky left-0 z-[1] flex h-full items-center justify-end border-r border-b border-subtle bg-surface pr-2',
          'font-sans text-xs text-tertiary tabular-nums',
          rowSelected && 'bg-hover text-secondary',
        )}
        style={{ width: props.gutterWidth }}
      >
        {props.rowNumber}
      </div>
      {columns.map((c) => {
        const col = c.index;
        const value = row[col] ?? null;
        const kind = kinds[col] ?? 'other';
        const selected = rowSelected && inSpans(spans, col);
        const active = activeCol === col;
        const match = query !== '' && cellMatches(value, query);
        return (
          <div
            key={col}
            role="gridcell"
            aria-colindex={col + 2}
            aria-selected={selected}
            data-cell=""
            data-r={displayRow}
            data-c={col}
            className={cn(
              'absolute top-0 h-full truncate border-r border-b border-subtle px-2 whitespace-pre',
              isNumericCell(kind, value) && 'text-right tabular-nums',
              match && 'bg-warning/20',
              currentMatchCol === col && 'grid-current-match bg-warning/40',
              selected && 'bg-selected',
              selected && match && 'bg-warning/30',
              active && 'grid-active-cell',
            )}
            style={{ left: c.start, width: c.size, lineHeight: `${props.height - 1}px` }}
          >
            <CellContent value={value} kind={kind} />
          </div>
        );
      })}
    </div>
  );
});
