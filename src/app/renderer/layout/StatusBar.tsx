import { useEffect, useState, type ReactNode } from 'react';
import { ENVIRONMENT_LABELS, envColor, isProduction } from '@shared/environment';
import { formatDuration } from '@shared/format';
import { cn } from '@shared/ui';
import { useConnectionsStore } from '@features/connections/renderer';
import { useActiveTab, useEditorUiStore, useExecutionSummary } from '@features/query-editor/renderer';

function Cell({ children, className, testId }: { children: ReactNode; className?: string; testId?: string }) {
  return (
    <div
      data-testid={testId}
      className={cn('flex h-full items-center gap-1.5 border-r border-subtle px-2.5 whitespace-nowrap', className)}
    >
      {children}
    </div>
  );
}

const RUNNING = new Set(['connecting', 'executing', 'receiving', 'cancelling']);

/** Re-renders every 100 ms while `active`, returning Date.now(). */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

const STATE_TEXT = {
  connected: 'Connected',
  connecting: 'Connecting…',
  disconnected: 'Not connected',
  error: 'Connection failed',
};

/**
 * 22px status bar of discrete cells separated by hairlines, all for the ACTIVE tab: connection
 * state, environment, server, live database, then rows / duration of its last execution and the
 * cursor position. Empty cells are omitted rather than shown as placeholders.
 */
export function StatusBar() {
  const tab = useActiveTab();
  const state = useConnectionsStore((s) =>
    tab?.profileId ? (s.statuses[tab.profileId]?.state ?? 'disconnected') : undefined,
  );
  const defaultDatabase = useConnectionsStore((s) => s.profiles.find((p) => p.id === tab?.profileId)?.defaultDatabase);
  const summary = useExecutionSummary(tab?.id);
  const cursor = useEditorUiStore((s) => s.cursor);
  const running = summary ? RUNNING.has(summary.status) : false;
  const now = useNow(running);
  const env = tab?.environment;
  const database = tab?.database ?? defaultDatabase;

  const duration = summary ? (running ? now - Date.parse(summary.startedAt) : summary.durationMs) : undefined;

  return (
    <footer
      className="flex h-(--statusbar-height) shrink-0 items-stretch border-t border-default bg-sidebar text-xs text-secondary tabular-nums"
      data-testid="statusbar"
    >
      {state ? (
        <Cell testId="status-connection">
          <span
            aria-hidden
            className={cn(
              'size-1.5 rounded-full',
              state === 'connected'
                ? 'bg-success'
                : state === 'error'
                  ? 'bg-error'
                  : state === 'connecting'
                    ? 'bg-warning'
                    : 'bg-disabled',
            )}
          />
          {STATE_TEXT[state]}
        </Cell>
      ) : tab ? (
        <Cell testId="status-connection" className="px-1">
          <button
            type="button"
            className="inline-flex h-4.5 items-center gap-1.5 rounded-control px-1.5 hover:bg-hover hover:text-primary"
            onClick={() => useEditorUiStore.getState().setConnectionMenuOpen(true)}
          >
            <span aria-hidden className="size-1.5 rounded-full bg-disabled" />
            No connection for this tab
          </button>
        </Cell>
      ) : null}
      {env ? (
        <Cell className={cn(isProduction(env) && 'bg-error-soft text-error')} testId="status-environment">
          <span
            aria-hidden
            className="size-1.5 rounded-full"
            style={{ background: envColor(env, tab?.environmentColor) }}
          />
          {ENVIRONMENT_LABELS[env]}
        </Cell>
      ) : null}
      {tab?.server ? <Cell testId="status-server">{tab.server}</Cell> : null}
      {tab?.profileId && database ? <Cell testId="status-database">{database}</Cell> : null}
      <div className="flex-1" />
      {summary && running ? (
        <Cell className="border-r-0 border-l" testId="status-execution">
          {summary.status === 'cancelling' ? 'Cancelling…' : 'Running…'}
        </Cell>
      ) : null}
      {summary && summary.resultSetCount > 0 ? (
        <Cell className="border-r-0 border-l" testId="status-rows">
          {summary.truncated
            ? `${summary.stored.toLocaleString()} of ${summary.received.toLocaleString()} rows`
            : `${summary.received.toLocaleString()} ${summary.received === 1 ? 'row' : 'rows'}`}
        </Cell>
      ) : summary && !running && summary.rowsAffected !== undefined ? (
        <Cell className="border-r-0 border-l" testId="status-rows">
          {summary.rowsAffected.toLocaleString()} {summary.rowsAffected === 1 ? 'row' : 'rows'} affected
        </Cell>
      ) : null}
      {duration !== undefined ? (
        <Cell className="border-r-0 border-l" testId="status-duration">
          {formatDuration(duration)}
        </Cell>
      ) : null}
      {tab ? (
        <Cell className="border-r-0 border-l" testId="status-cursor">
          Ln {cursor.line}, Col {cursor.column}
          {cursor.selected > 0 ? (
            <span className="text-tertiary">({cursor.selected.toLocaleString()} selected)</span>
          ) : null}
        </Cell>
      ) : null}
    </footer>
  );
}
