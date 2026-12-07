import { forwardRef, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import {
  ChevronDown,
  Copy,
  Database,
  Ellipsis,
  Files,
  Loader2,
  Maximize2,
  PanelBottom,
  Play,
  Plus,
  Square,
  WandSparkles,
} from 'lucide-react';
import { ENVIRONMENT_LABELS, envColor, isProduction } from '@shared/environment';
import {
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
  cn,
  inputClass,
  Kbd,
} from '@shared/ui';
import { runCommand } from '@app/renderer/commands';
import { profileAddress, type ConnectionState } from '@features/connections/contracts';
import { EnvDot, useConnections, useConnectionsStore } from '@features/connections/renderer';
import type { DatabaseInfo } from '@features/database-explorer/contracts';
import { changeTabConnection, changeTabDatabase, duplicateTab, ensureConnected, focusEditor, notify } from './actions';
import { useEditorUiStore } from './editorUiStore';
import { isBusyStatus, useTabStatus } from './execution';
import { getDatabases, peekDatabases } from './metadataCache';
import type { QueryTab } from './tabsModel';
import { useActiveTab } from './tabsStore';

const ICON = { size: 14, strokeWidth: 1.75 } as const;

const Chip = forwardRef<HTMLButtonElement, ComponentProps<'button'> & { label: string; children: ReactNode }>(
  function Chip({ children, label, className, ...props }, ref) {
    return (
      <button
        ref={ref}
        type="button"
        aria-label={label}
        className={cn(
          'inline-flex h-6 max-w-60 min-w-0 items-center gap-1.5 rounded-control border border-default bg-input pr-1.5 pl-2 text-sm text-primary',
          'transition-colors duration-(--duration-fast) hover:border-strong hover:bg-hover',
          'focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-focus',
          'disabled:text-tertiary disabled:hover:border-default disabled:hover:bg-input',
          className,
        )}
        {...props}
      >
        {children}
        <ChevronDown size={14} strokeWidth={1.75} className="shrink-0 text-tertiary" />
      </button>
    );
  },
);

const STATE_LABEL: Partial<Record<ConnectionState, string>> = {
  connected: 'Connected',
  connecting: 'Connecting…',
  error: 'Failed',
};

function ConnectionSelector({ tab }: { tab: QueryTab | undefined }) {
  const entries = useConnections();
  const open = useEditorUiStore((s) => s.connectionMenuOpen);
  const setOpen = useEditorUiStore((s) => s.setConnectionMenuOpen);
  const connected = Boolean(tab?.profileId);

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild disabled={!tab}>
        <Chip label="Connection" data-testid="connection-chip">
          <span
            aria-hidden
            className="size-1.5 shrink-0 rounded-full"
            style={{
              background: tab?.environment ? envColor(tab.environment, tab.environmentColor) : 'var(--text-disabled)',
            }}
          />
          <span className={cn('truncate', !connected && 'text-secondary')}>
            {tab?.connectionName ?? 'Choose connection'}
          </span>
        </Chip>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-96 min-w-64 overflow-y-auto" data-testid="connection-menu">
        {entries.length > 0 ? <DropdownMenuLabel>Run this tab on</DropdownMenuLabel> : null}
        {entries.map(({ profile, status }) => (
          <DropdownMenuItem
            key={profile.id}
            onSelect={() => {
              if (tab) void changeTabConnection(tab.id, profile.id).then(focusEditor);
            }}
            className={cn(profile.id === tab?.profileId && 'bg-selected')}
          >
            <EnvDot kind={profile.environment} color={profile.environmentColor} />
            <span className="min-w-0 truncate">{profile.name}</span>
            <span className="ml-auto truncate pl-4 text-xs text-tertiary">
              {STATE_LABEL[status.state] ?? ENVIRONMENT_LABELS[profile.environment]}
            </span>
          </DropdownMenuItem>
        ))}
        {entries.length > 0 ? <DropdownMenuSeparator /> : null}
        <DropdownMenuItem onSelect={() => runCommand('connection.new')}>
          <Plus />
          New connection…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function DatabaseSelector({ tab }: { tab: QueryTab | undefined }) {
  const profileId = tab?.profileId;
  const status = useConnectionsStore((s) => (profileId ? s.statuses[profileId]?.state : undefined));
  const defaultDatabase = useConnectionsStore((s) => s.profiles.find((p) => p.id === profileId)?.defaultDatabase);
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<{ profileId: string; list: DatabaseInfo[] } | null>(null);
  const [filter, setFilter] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const databases =
    loaded && loaded.profileId === profileId ? loaded.list : profileId ? peekDatabases(profileId) : undefined;
  const loading = open && status === 'connected' && !databases;

  useEffect(() => {
    if (!open) return;
    // Radix focuses the menu itself on open; move focus to the filter right after.
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open || !profileId || status !== 'connected') return;
    let cancelled = false;
    void getDatabases(profileId).then((list) => {
      if (!cancelled && list) setLoaded({ profileId, list });
    });
    return () => {
      cancelled = true;
    };
  }, [open, profileId, status]);

  const visible = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return (databases ?? []).filter((d) => !f || d.name.toLowerCase().includes(f));
  }, [databases, filter]);
  const user = visible.filter((d) => !d.isSystem && !d.isSnapshot);
  const system = visible.filter((d) => d.isSystem && !d.isSnapshot);
  const snapshots = visible.filter((d) => d.isSnapshot);

  const choose = (name: string) => {
    setOpen(false);
    if (tab && name.trim()) void changeTabDatabase(tab.id, name.trim()).then(focusEditor);
  };

  const item = (d: DatabaseInfo) => (
    <DropdownMenuItem
      key={d.name}
      disabled={!d.accessible}
      onSelect={() => choose(d.name)}
      className={cn(d.name === tab?.database && 'bg-selected')}
    >
      <Database />
      <span className="min-w-0 truncate">{d.name}</span>
      {!d.accessible ? (
        <span className="ml-auto pl-4 text-xs text-tertiary">
          {d.state === 'ONLINE' ? 'No access' : d.state.toLowerCase()}
        </span>
      ) : null}
    </DropdownMenuItem>
  );

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setFilter('');
      }}
    >
      <DropdownMenuTrigger asChild disabled={!profileId}>
        <Chip label="Database" data-testid="database-chip">
          <Database size={14} strokeWidth={1.75} className="shrink-0 text-tertiary" />
          <span className={cn('truncate', !tab?.database && 'text-secondary')}>
            {tab?.database ?? defaultDatabase ?? 'Default database'}
          </span>
        </Chip>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-96 min-w-56 overflow-y-auto" data-testid="database-menu">
        <div className="p-1 pb-1.5">
          <input
            ref={inputRef}
            aria-label="Database name"
            placeholder={status === 'connected' ? 'Filter or type a name' : 'Type a database name'}
            value={filter}
            spellCheck={false}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') {
                const exact = visible.find((d) => d.name.toLowerCase() === filter.trim().toLowerCase());
                choose(exact?.name ?? (visible.length === 1 ? visible[0]!.name : filter));
              }
              if (e.key === 'Escape') setOpen(false);
            }}
            className={inputClass}
          />
        </div>
        {status !== 'connected' ? (
          <DropdownMenuItem
            onSelect={(e) => {
              e.preventDefault();
              if (profileId) void ensureConnected(profileId);
            }}
          >
            Connect to list databases
          </DropdownMenuItem>
        ) : null}
        {loading ? (
          <div className="flex h-6 items-center gap-2 px-2 text-sm text-secondary">
            <Loader2 size={14} strokeWidth={1.75} className="animate-spin" />
            Loading databases…
          </div>
        ) : null}
        {user.map(item)}
        {system.length > 0 ? (
          <>
            {user.length > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuLabel>System databases</DropdownMenuLabel>
            {system.map(item)}
          </>
        ) : null}
        {snapshots.length > 0 ? (
          <>
            {user.length + system.length > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuLabel>Database snapshots</DropdownMenuLabel>
            {snapshots.map(item)}
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function copyConnectionInfo(tab: QueryTab): void {
  const profile = useConnectionsStore.getState().profiles.find((p) => p.id === tab.profileId);
  if (!profile) return;
  const lines = [
    `Connection: ${profile.name} (${ENVIRONMENT_LABELS[profile.environment]})`,
    `Server: ${profileAddress(profile)}`,
    `Database: ${tab.database ?? profile.defaultDatabase ?? 'default'}`,
    `Login: ${profile.domain ? `${profile.domain}\\` : ''}${profile.username}`,
  ];
  void navigator.clipboard.writeText(lines.join('\n')).catch(() => notify("Couldn't copy to the clipboard."));
}

/**
 * Compact query toolbar (32px). The connection/database chips are the single source of truth for
 * "where will this run".
 */
export function QueryToolbar() {
  const tab = useActiveTab();
  const status = useTabStatus(tab?.id);
  const busy = isBusyStatus(status);
  const wordWrap = useEditorUiStore((s) => s.wordWrap);
  const production = isProduction(tab?.environment);
  const connected = Boolean(tab?.profileId);

  return (
    <div
      className="flex h-(--toolbar-height) shrink-0 items-center gap-1 border-b border-subtle bg-surface px-2"
      data-testid="query-toolbar"
    >
      <Tooltip
        label={connected ? (production ? 'Run on production' : 'Run') : 'Choose a connection to run'}
        shortcut="CmdOrCtrl+Enter"
      >
        <Button
          variant="default"
          data-testid="run-button"
          className={cn(
            'pr-2.5 pl-1.5',
            production && 'border-env-production/60 text-env-production hover:bg-error-soft',
          )}
          onClick={() => runCommand('query.execute')}
          disabled={!tab || busy}
        >
          {busy ? (
            <Loader2 {...ICON} className="animate-spin" />
          ) : (
            <Play
              {...ICON}
              className={production ? 'text-env-production' : connected ? 'text-success' : undefined}
              fill="currentColor"
              fillOpacity={0.15}
            />
          )}
          {production ? 'Run on production' : 'Run'}
        </Button>
      </Tooltip>
      <Tooltip label="Stop" shortcut="CmdOrCtrl+.">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Stop"
          data-testid="stop-button"
          disabled={!busy || status === 'cancelling'}
          onClick={() => runCommand('query.cancel')}
        >
          <Square size={14} strokeWidth={1.75} fill="currentColor" className={busy ? 'text-error' : undefined} />
        </Button>
      </Tooltip>

      <div className="mx-1.5 h-4 w-px bg-default" aria-hidden />

      <ConnectionSelector tab={tab} />
      <DatabaseSelector tab={tab} />

      <div className="flex-1" />

      <Tooltip label="Format SQL" shortcut="CmdOrCtrl+Shift+F">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Format SQL"
          disabled={!tab}
          onClick={() => runCommand('edit.formatSql')}
        >
          <WandSparkles {...ICON} />
        </Button>
      </Tooltip>
      <DropdownMenu>
        <Tooltip label="More actions">
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="More actions" disabled={!tab}>
              <Ellipsis {...ICON} />
            </Button>
          </DropdownMenuTrigger>
        </Tooltip>
        <DropdownMenuContent align="end" className="min-w-52">
          <DropdownMenuItem shortcut="CmdOrCtrl+S" onSelect={() => runCommand('file.save')}>
            Save
          </DropdownMenuItem>
          <DropdownMenuItem shortcut="CmdOrCtrl+Shift+S" onSelect={() => runCommand('file.saveAs')}>
            Save as…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => tab && duplicateTab(tab.id)}>
            <Files />
            Duplicate tab
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuCheckboxItem checked={wordWrap} onSelect={() => runCommand('view.toggleWordWrap')}>
            Word wrap
            <Kbd shortcut="Alt+Z" className="ml-auto pl-4" />
          </DropdownMenuCheckboxItem>
          <DropdownMenuItem disabled={!connected} onSelect={() => tab && copyConnectionInfo(tab)}>
            <Copy />
            Copy connection info
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => runCommand('view.maximizeEditor')}>
            <Maximize2 />
            Maximize editor
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => runCommand('view.maximizeResults')}>
            <PanelBottom />
            Maximize results
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
