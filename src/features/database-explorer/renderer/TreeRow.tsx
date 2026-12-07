import { memo, type CSSProperties } from 'react';
import {
  ChevronRight,
  CircleAlert,
  Columns3,
  Database,
  Eye,
  Folder,
  Key,
  Link,
  ListTree,
  Loader2,
  Lock,
  SquareFunction,
  Table2,
  Variable,
  Workflow,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { Tooltip, cn } from '@shared/ui';
import type { IconKind, TreeRow as Row } from './tree';

export const ROW_HEIGHT = 22;
const INDENT = 12;
/** Connection rows start their chevron at 6px; tree depth 0 sits one indent further in. */
const BASE_PADDING = 6 + INDENT;

const ICONS: Record<IconKind, LucideIcon> = {
  folder: Folder,
  database: Database,
  table: Table2,
  view: Eye,
  procedure: Workflow,
  function: SquareFunction,
  synonym: Link,
  column: Columns3,
  key: Key,
  index: ListTree,
  trigger: Zap,
  parameter: Variable,
};

export interface TreeRowProps {
  row: Row;
  index: number;
  selected: boolean;
  tabbable: boolean;
  style: CSSProperties;
  onToggle(row: Row): void;
  onRetry(row: Row): void;
}

export const TreeRow = memo(function TreeRow({
  row,
  index,
  selected,
  tabbable,
  style,
  onToggle,
  onRetry,
}: TreeRowProps) {
  const status = row.ref.type === 'status' ? row.ref : undefined;
  const Icon = row.icon ? ICONS[row.icon] : undefined;
  const element = (
    <div
      role="treeitem"
      aria-level={row.depth + 2}
      aria-expanded={row.expandable ? row.expanded : undefined}
      aria-selected={status ? undefined : selected}
      aria-label={row.prefix ? `${row.prefix}.${row.label}` : row.label}
      tabIndex={tabbable ? 0 : -1}
      data-node-id={row.id}
      data-index={index}
      data-kind={
        row.ref.type === 'object'
          ? row.ref.category
          : row.ref.type === 'status'
            ? `status-${row.ref.status}`
            : row.ref.type
      }
      data-testid="explorer-node"
      style={{ ...style, height: ROW_HEIGHT, paddingLeft: BASE_PADDING + row.depth * INDENT }}
      className={cn(
        'flex items-center gap-1.5 pr-2 text-sm outline-none select-none',
        !status && 'hover:bg-hover',
        'focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-focus',
        selected && !status && 'bg-selected hover:bg-selected',
      )}
    >
      <span className="inline-flex w-3.5 shrink-0 justify-center text-faint">
        {row.expandable ? (
          <ChevronRight
            size={14}
            strokeWidth={1.75}
            aria-hidden
            data-testid="explorer-chevron"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onToggle(row);
            }}
            className={cn('transition-transform duration-(--duration-fast)', row.expanded && 'rotate-90')}
          />
        ) : null}
      </span>
      {status?.status === 'loading' ? (
        <>
          <Loader2 size={14} strokeWidth={1.75} aria-hidden className="shrink-0 animate-spin text-tertiary" />
          <span className="truncate text-tertiary">Loading…</span>
        </>
      ) : status?.status === 'error' ? (
        <>
          <CircleAlert size={14} strokeWidth={1.75} aria-hidden className="shrink-0 text-error" />
          <Tooltip label={<span className="block max-w-80">{row.label}</span>} side="right">
            <span className="min-w-0 truncate text-secondary" role="alert">
              {row.label}
            </span>
          </Tooltip>
          <button
            type="button"
            tabIndex={-1}
            className="ml-auto h-4.5 shrink-0 rounded-control px-1.5 text-xs text-accent hover:bg-hover"
            onClick={() => onRetry(row)}
          >
            Retry
          </button>
        </>
      ) : status ? (
        <span className="truncate text-tertiary">{row.label}</span>
      ) : (
        <>
          {Icon ? (
            <Icon
              size={14}
              strokeWidth={1.75}
              aria-hidden
              className={cn('shrink-0', row.emphasis ? 'text-warning' : 'text-faint')}
            />
          ) : null}
          <span
            className={cn(
              'min-w-0 truncate',
              row.detail && 'shrink-0 max-w-[68%]',
              row.locked ? 'text-tertiary' : 'text-primary',
            )}
          >
            {row.prefix ? <span className="text-secondary">{row.prefix}.</span> : null}
            {row.label}
          </span>
          {row.count !== undefined ? (
            <span className="shrink-0 text-xs text-tertiary tabular-nums" data-testid="explorer-count">
              {row.count}
            </span>
          ) : null}
          {row.detail ? <span className="min-w-0 truncate text-xs text-tertiary">{row.detail}</span> : null}
          {row.locked ? (
            <Lock size={14} strokeWidth={1.75} aria-label="No access" className="ml-auto shrink-0 text-tertiary" />
          ) : null}
        </>
      )}
    </div>
  );
  if (row.locked) {
    return (
      <Tooltip label={<span className="block max-w-72">{row.locked}</span>} side="right">
        {element}
      </Tooltip>
    );
  }
  return element;
});
