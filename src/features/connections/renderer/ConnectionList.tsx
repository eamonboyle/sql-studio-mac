import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronRight, CircleAlert, Loader2 } from 'lucide-react';
import { envColor, isProduction } from '@shared/environment';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  Tooltip,
  cn,
} from '@shared/ui';
import { profileAddress } from '../contracts';
import { useConnections, useConnectionsStore, type ConnectionEntry } from './connectionsStore';

export interface ConnectionListProps {
  /**
   * Content nested under a CONNECTED profile when it is expanded (the database explorer passes
   * its database tree here). When omitted, rows are not expandable.
   */
  renderChildren?: (profileId: string) => ReactNode;
}

/** Explorer list of saved connections: environment rail, name, address, live status, context menu. */
export function ConnectionList({ renderChildren }: ConnectionListProps) {
  const entries = useConnections();
  const selectedId = useConnectionsStore((s) => s.selectedId);
  const expanded = useConnectionsStore((s) => s.expanded);
  const store = useConnectionsStore.getState;
  const listRef = useRef<HTMLDivElement>(null);
  const tabbableId = entries.some((e) => e.profile.id === selectedId) ? selectedId : entries[0]?.profile.id;

  const focusRow = (id: string) =>
    listRef.current?.querySelector<HTMLElement>(`[data-profile-id="${CSS.escape(id)}"]`)?.focus();

  const onKeyDown = (e: KeyboardEvent, entry: ConnectionEntry, index: number) => {
    const { profile, status } = entry;
    const expandable = Boolean(renderChildren) && status.state === 'connected';
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const next = entries[index + (e.key === 'ArrowDown' ? 1 : -1)];
      if (next) {
        store().select(next.profile.id);
        focusRow(next.profile.id);
      }
    } else if (e.key === 'Enter') {
      if (status.state === 'connected') {
        if (expandable) store().setExpanded(profile.id, !expanded[profile.id]);
      } else void store().connect(profile.id);
    } else if (e.key === 'ArrowRight' && expandable) {
      store().setExpanded(profile.id, true);
    } else if (e.key === 'ArrowLeft' && expandable) {
      store().setExpanded(profile.id, false);
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      store().requestRemove(profile.id);
    } else return;
    e.preventDefault();
  };

  return (
    <div ref={listRef} role="tree" aria-label="Connections" className="py-1" data-testid="connection-list">
      {entries.map((entry, index) => {
        const { profile, status } = entry;
        const expandable = Boolean(renderChildren) && status.state === 'connected';
        const open = expandable && Boolean(expanded[profile.id]);
        return (
          <div key={profile.id} role="none">
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <ConnectionRow
                  entry={entry}
                  selected={selectedId === profile.id}
                  tabbable={tabbableId === profile.id}
                  expandable={expandable}
                  open={open}
                  onKeyDown={(e) => onKeyDown(e, entry, index)}
                />
              </ContextMenuTrigger>
              <ConnectionMenu entry={entry} />
            </ContextMenu>
            {open && renderChildren ? <div role="group">{renderChildren(profile.id)}</div> : null}
          </div>
        );
      })}
    </div>
  );
}

function ConnectionRow({
  entry,
  selected,
  tabbable,
  expandable,
  open,
  onKeyDown,
  ...rest
}: {
  entry: ConnectionEntry;
  selected: boolean;
  tabbable: boolean;
  expandable: boolean;
  open: boolean;
  onKeyDown: (e: KeyboardEvent) => void;
}) {
  const { profile, status } = entry;
  const store = useConnectionsStore.getState;
  const production = isProduction(profile.environment);

  return (
    <div
      {...rest}
      role="treeitem"
      tabIndex={tabbable ? 0 : -1}
      aria-selected={selected}
      aria-expanded={expandable ? open : undefined}
      aria-label={profile.name}
      data-profile-id={profile.id}
      data-connection-state={status.state}
      data-environment={profile.environment}
      data-testid="connection-row"
      onMouseDown={() => store().select(profile.id)}
      onFocus={() => store().select(profile.id)}
      onDoubleClick={() => {
        if (status.state === 'connected') {
          if (expandable) store().setExpanded(profile.id, !open);
        } else void store().connect(profile.id);
      }}
      onKeyDown={onKeyDown}
      className={cn(
        'group relative flex h-6 items-center gap-1.5 pr-2 pl-1.5 text-sm outline-none',
        'hover:bg-hover focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-focus',
        selected && 'bg-selected hover:bg-selected',
      )}
    >
      <span className="inline-flex w-3.5 shrink-0 justify-center text-faint">
        {expandable ? (
          <ChevronRight
            size={14}
            strokeWidth={1.75}
            aria-hidden
            onClick={(e) => {
              e.stopPropagation();
              store().setExpanded(profile.id, !open);
            }}
            className={cn('transition-transform duration-(--duration-fast)', open && 'rotate-90')}
          />
        ) : null}
      </span>
      <span
        aria-hidden
        data-testid="connection-env-rail"
        className={cn('h-3.5 w-0.5 shrink-0 rounded-full', status.state !== 'connected' && !production && 'opacity-60')}
        style={{ background: envColor(profile.environment, profile.environmentColor) }}
      />
      {/* The address wraps onto a clipped second line when it can't show at least a few characters. */}
      <span
        className="flex h-4 min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5 overflow-hidden"
        title={`${profile.name}, ${profileAddress(profile)}`}
      >
        <span className="max-w-full truncate text-primary">{profile.name}</span>
        <span className="min-w-[7ch] flex-1 truncate text-xs text-tertiary">{profileAddress(profile)}</span>
      </span>
      {production ? (
        <span className="shrink-0 text-2xs font-medium text-error" data-testid="connection-production-label">
          Production
        </span>
      ) : null}
      <StatusGlyph entry={entry} />
    </div>
  );
}

function StatusGlyph({ entry }: { entry: ConnectionEntry }) {
  const { status } = entry;
  if (status.state === 'connecting') {
    return (
      <Loader2
        size={14}
        strokeWidth={1.75}
        className="shrink-0 animate-spin text-secondary"
        aria-label="Connecting"
        data-testid="connection-status"
      />
    );
  }
  if (status.state === 'connected') {
    return (
      <Tooltip label={status.serverVersion ?? 'Connected'} side="right">
        <span
          className="inline-flex size-3 shrink-0 items-center justify-center"
          aria-label="Connected"
          data-testid="connection-status"
        >
          <span className="size-1.5 rounded-full bg-success" />
        </span>
      </Tooltip>
    );
  }
  if (status.state === 'error') {
    return (
      <Tooltip label={<span className="max-w-72">{status.error?.message ?? 'Connection failed'}</span>} side="right">
        <CircleAlert
          size={14}
          strokeWidth={1.75}
          className="shrink-0 text-error"
          aria-label="Connection failed"
          data-testid="connection-status"
        />
      </Tooltip>
    );
  }
  return null;
}

function ConnectionMenu({ entry }: { entry: ConnectionEntry }) {
  const { profile, status } = entry;
  const store = useConnectionsStore.getState;
  const connected = status.state === 'connected';
  return (
    <ContextMenuContent data-testid="connection-menu">
      {connected ? (
        <ContextMenuItem onSelect={() => void store().disconnect(profile.id)}>Disconnect</ContextMenuItem>
      ) : (
        <ContextMenuItem disabled={status.state === 'connecting'} onSelect={() => void store().connect(profile.id)}>
          Connect
        </ContextMenuItem>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => store().openEditConnection(profile.id)}>Edit…</ContextMenuItem>
      <ContextMenuItem onSelect={() => void store().duplicate(profile.id)}>Duplicate</ContextMenuItem>
      <ContextMenuItem disabled={!profile.hasSavedPassword} onSelect={() => void store().forgetPassword(profile.id)}>
        Forget saved password
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem
        className="text-error data-[highlighted]:bg-error-soft"
        onSelect={() => store().requestRemove(profile.id)}
      >
        Remove…
      </ContextMenuItem>
    </ContextMenuContent>
  );
}
