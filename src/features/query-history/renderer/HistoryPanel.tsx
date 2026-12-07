import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Ban, CircleAlert, CircleCheck, Copy, ExternalLink, History, Search, Trash2 } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  EmptyState,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip,
  cn,
} from '@shared/ui';
import { runCommand } from '@app/renderer/commands';
import { EnvDot, useConnectionsStore } from '@features/connections/renderer';
import { openQueryTab } from '@features/query-editor/renderer';
import { useSettingsStore } from '@features/settings/renderer';
import type { HistoryEntry, HistoryStatus } from '../contracts';
import { formatDuration } from '@shared/format';
import { absoluteTime, firstLine, relativeTime } from './format';
import { useHistoryStore } from './historyStore';

const ROW_HEIGHT = 46;
const ALL = '__all';
const STATUS_LABEL: Record<HistoryStatus, string> = {
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

function StatusIcon({ status }: { status: HistoryStatus }) {
  if (status === 'failed')
    return <CircleAlert size={14} strokeWidth={1.75} aria-label="Failed" className="shrink-0 text-error" />;
  if (status === 'cancelled')
    return <Ban size={14} strokeWidth={1.75} aria-label="Cancelled" className="shrink-0 text-tertiary" />;
  return <CircleCheck size={14} strokeWidth={1.75} aria-label="Completed" className="shrink-0 text-tertiary" />;
}

/** Opens the SQL in a new tab with the original connection context. Never executes it. */
export function openHistoryEntry(entry: HistoryEntry): void {
  const exists = useConnectionsStore.getState().profiles.some((p) => p.id === entry.profileId);
  openQueryTab({
    sql: entry.sql,
    ...(exists ? { profileId: entry.profileId, ...(entry.database ? { database: entry.database } : {}) } : {}),
  });
}

function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

function FilterSelect({
  label,
  value,
  allLabel,
  options,
  onChange,
  className = 'min-w-0 flex-1',
}: {
  label: string;
  value: string;
  allLabel: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  className?: string;
}) {
  return (
    <Select value={value || undefined} onValueChange={(v) => onChange(v === ALL ? '' : v)}>
      <SelectTrigger aria-label={label} className={cn('shrink-0 data-[state=open]:border-accent', className)}>
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>{allLabel}</SelectItem>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function Filters() {
  const query = useHistoryStore((s) => s.query);
  const profileId = useHistoryStore((s) => s.profileId);
  const database = useHistoryStore((s) => s.database);
  const status = useHistoryStore((s) => s.status);
  const facets = useHistoryStore((s) => s.facets);
  const setFilters = useHistoryStore((s) => s.setFilters);
  const focusSearch = useHistoryStore((s) => s.focusSearch);
  const [text, setText] = useState(query);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (text === query) return;
    const t = setTimeout(() => setFilters({ query: text }), 200);
    return () => clearTimeout(t);
  }, [text, query, setFilters]);

  useEffect(() => {
    if (focusSearch > 0) inputRef.current?.focus();
  }, [focusSearch]);

  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-b border-subtle p-2">
      <div className="relative">
        <Search
          size={14}
          strokeWidth={1.75}
          aria-hidden
          className="pointer-events-none absolute top-1.75 left-2 text-tertiary"
        />
        <Input
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Search history"
          aria-label="Search history"
          data-testid="history-search"
          className="pl-6.5"
        />
      </div>
      <FilterSelect
        label="Connection"
        value={profileId}
        allLabel="All connections"
        options={facets.profiles.map((p) => ({ value: p.id, label: p.name }))}
        onChange={(v) => setFilters({ profileId: v })}
        className="w-full"
      />
      <div className="flex gap-1">
        <FilterSelect
          label="Database"
          value={database}
          allLabel="All databases"
          options={facets.databases.map((d) => ({ value: d, label: d }))}
          onChange={(v) => setFilters({ database: v })}
        />
        <FilterSelect
          label="Status"
          value={status}
          allLabel="Any status"
          options={(Object.keys(STATUS_LABEL) as HistoryStatus[]).map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
          onChange={(v) => setFilters({ status: v as HistoryStatus | '' })}
        />
      </div>
    </div>
  );
}

function Row({
  entry,
  selected,
  now,
  top,
  onSelect,
}: {
  entry: HistoryEntry;
  selected: boolean;
  now: number;
  top: number;
  onSelect: () => void;
}) {
  const profile = useConnectionsStore((s) => s.profiles.find((p) => p.id === entry.profileId));
  return (
    <div
      role="option"
      aria-selected={selected}
      data-testid="history-row"
      data-status={entry.status}
      className={cn(
        'absolute inset-x-0 flex cursor-default flex-col justify-center gap-0.5 px-3 select-none',
        selected ? 'bg-selected' : 'hover:bg-hover',
        entry.status === 'cancelled' && 'text-tertiary',
      )}
      style={{ top, height: ROW_HEIGHT }}
      onClick={onSelect}
      onDoubleClick={() => openHistoryEntry(entry)}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-mono text-sm">{firstLine(entry.sql) || '(empty)'}</span>
        <Tooltip label={absoluteTime(entry.executedAt)} side="right">
          <span className="shrink-0 text-xs text-tertiary tabular-nums">{relativeTime(entry.executedAt, now)}</span>
        </Tooltip>
      </div>
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-secondary">
        {profile ? (
          <EnvDot kind={profile.environment} color={profile.environmentColor} />
        ) : (
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-faint" />
        )}
        {/* The database is the useful context: it keeps its width and the connection name truncates. */}
        <span
          className="flex min-w-0 flex-1 items-baseline gap-1.5"
          title={entry.database ? `${entry.profileName}, ${entry.database}` : entry.profileName}
        >
          {entry.database ? <span className="max-w-full shrink-0 truncate text-primary">{entry.database}</span> : null}
          <span className="min-w-0 truncate">{entry.profileName}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-tertiary tabular-nums">
          {formatDuration(entry.durationMs)}
          <StatusIcon status={entry.status} />
        </span>
      </div>
    </div>
  );
}

function Preview({ entry }: { entry: HistoryEntry }) {
  const remove = useHistoryStore((s) => s.remove);
  return (
    <div className="flex max-h-52 shrink-0 flex-col border-t border-subtle" data-testid="history-preview">
      <pre
        className="min-h-8 overflow-auto px-3 py-2 font-mono text-xs whitespace-pre-wrap break-words text-primary"
        tabIndex={0}
        aria-label="Full SQL"
      >
        {entry.sql}
      </pre>
      <div className="flex shrink-0 items-center gap-1 border-t border-subtle px-2 py-1.5">
        <Button variant="primary" size="md" onClick={() => openHistoryEntry(entry)} data-testid="history-open">
          <ExternalLink size={14} strokeWidth={1.75} />
          Open in new tab
        </Button>
        <Tooltip label="Copy SQL">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Copy SQL"
            onClick={() => void navigator.clipboard.writeText(entry.sql)}
          >
            <Copy size={14} strokeWidth={1.75} />
          </Button>
        </Tooltip>
        <Tooltip label="Delete from history">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Delete from history"
            data-testid="history-delete"
            onClick={() => void remove(entry.id)}
          >
            <Trash2 size={14} strokeWidth={1.75} />
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}

function ClearAll({ disabled }: { disabled: boolean }) {
  const clearAll = useHistoryStore((s) => s.clearAll);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip label="Clear history">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Clear history"
          disabled={disabled}
          data-testid="history-clear-open"
          onClick={() => setOpen(true)}
        >
          <Trash2 size={14} strokeWidth={1.75} />
        </Button>
      </Tooltip>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title="Clear query history?"
          width={400}
          data-testid="history-clear-dialog"
          description="This permanently deletes every saved query on this Mac. It can't be undone."
          footer={
            <>
              <DialogClose asChild>
                <Button variant="ghost">Cancel</Button>
              </DialogClose>
              <Button
                variant="danger"
                data-testid="history-clear-confirm"
                onClick={() => {
                  setOpen(false);
                  void clearAll();
                }}
              >
                Clear history
              </Button>
            </>
          }
        >
          {null}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Sidebar History view: search, filters, virtualised list, preview of the selected entry. */
export function HistoryPanel() {
  const entries = useHistoryStore((s) => s.entries);
  const total = useHistoryStore((s) => s.total);
  const loaded = useHistoryStore((s) => s.loaded);
  const selectedId = useHistoryStore((s) => s.selectedId);
  const select = useHistoryStore((s) => s.select);
  const loadMore = useHistoryStore((s) => s.loadMore);
  const remove = useHistoryStore((s) => s.remove);
  const filtering = useHistoryStore((s) => Boolean(s.query.trim() || s.profileId || s.database || s.status));
  const enabled = useSettingsStore((s) => s.settings.historyEnabled);
  const now = useNow();
  const scrollRef = useRef<HTMLDivElement>(null);
  const selected = useMemo(() => entries.find((e) => e.id === selectedId), [entries, selectedId]);

  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
  });
  const items = virtualizer.getVirtualItems();
  const lastIndex = items.length ? items[items.length - 1]!.index : -1;
  useEffect(() => {
    if (lastIndex >= entries.length - 10) void loadMore();
  }, [lastIndex, entries.length, loadMore]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const index = entries.findIndex((x) => x.id === selectedId);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = Math.min(entries.length - 1, Math.max(0, index + (e.key === 'ArrowDown' ? 1 : -1)));
      const entry = entries[next];
      if (entry) {
        select(entry.id);
        virtualizer.scrollToIndex(next);
      }
    } else if (e.key === 'Enter' && selected) {
      e.preventDefault();
      openHistoryEntry(selected);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
      e.preventDefault();
      void remove(selected.id);
    }
  };

  const showOff = !enabled && loaded && total === 0 && !filtering;
  const showEmpty = enabled && loaded && total === 0 && !filtering;

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="history-panel">
      <div className="flex h-(--tabstrip-height) shrink-0 items-center justify-between border-b border-subtle pr-1.5 pl-3">
        <h2 className="text-sm font-medium text-secondary">
          History
          {total > 0 ? <span className="ml-1.5 font-normal text-tertiary">{total}</span> : null}
        </h2>
        <ClearAll disabled={!loaded || (total === 0 && !filtering && entries.length === 0)} />
      </div>
      {showOff ? (
        <EmptyState
          className="pt-16"
          icon={<History strokeWidth={1.75} />}
          title="History is off"
          description="Query history is off. Turn it on in Settings to keep a searchable list of queries you run on this Mac."
          action={<Button onClick={() => runCommand('app.settings')}>Open settings</Button>}
        />
      ) : showEmpty ? (
        <EmptyState className="pt-16" icon={<History strokeWidth={1.75} />} title="Queries you run will appear here." />
      ) : (
        <>
          <Filters />
          {!enabled ? (
            <p className="shrink-0 border-b border-subtle px-3 py-1.5 text-xs text-tertiary">
              History is off, so new queries aren't recorded.{' '}
              <button type="button" className="text-accent hover:underline" onClick={() => runCommand('app.settings')}>
                Open settings
              </button>
            </p>
          ) : null}
          <div
            ref={scrollRef}
            role="listbox"
            aria-label="Query history"
            tabIndex={0}
            data-testid="history-list"
            className="min-h-0 flex-1 overflow-auto outline-none focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-focus"
            onKeyDown={onKeyDown}
          >
            {entries.length === 0 && loaded ? (
              <p className="px-3 py-6 text-center text-sm text-secondary">No queries match.</p>
            ) : (
              <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
                {items.map((item) => {
                  const entry = entries[item.index]!;
                  return (
                    <Row
                      key={entry.id}
                      entry={entry}
                      selected={entry.id === selectedId}
                      now={now}
                      top={item.start}
                      onSelect={() => select(entry.id)}
                    />
                  );
                })}
              </div>
            )}
          </div>
          {selected ? <Preview entry={selected} /> : null}
        </>
      )}
    </div>
  );
}
