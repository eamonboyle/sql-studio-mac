import { PanelLeft, Settings } from 'lucide-react';
import { envColor } from '@shared/environment';
import { Button, Tooltip } from '@shared/ui';
import { useConnectionsStore } from '@features/connections/renderer';
import { useActiveTab } from '@features/query-editor/renderer';
import { useLayoutStore } from '@features/workspace/renderer';
import { runCommand } from '../commands';

/**
 * 38px hiddenInset title bar. The whole bar is a drag region; interactive children opt out with
 * `no-drag`. Left inset leaves room for the macOS traffic lights.
 */
export function TitleBar() {
  const tab = useActiveTab();
  const collapsed = useLayoutStore((s) => s.explorerCollapsed);
  const defaultDatabase = useConnectionsStore((s) => s.profiles.find((p) => p.id === tab?.profileId)?.defaultDatabase);
  const database = tab?.database ?? defaultDatabase;

  return (
    <header
      className="drag-region relative flex h-(--titlebar-height) shrink-0 items-center border-b border-default bg-sidebar"
      data-testid="titlebar"
    >
      <div className="flex items-center pl-(--traffic-light-inset)">
        <Tooltip label={collapsed ? 'Show explorer' : 'Hide explorer'} shortcut="CmdOrCtrl+B">
          <Button
            variant="ghost"
            size="icon"
            className="no-drag"
            aria-label="Toggle explorer"
            aria-pressed={!collapsed}
            onClick={() => runCommand('view.toggleExplorer')}
          >
            <PanelLeft size={15} strokeWidth={1.75} />
          </Button>
        </Tooltip>
      </div>

      <div
        className="pointer-events-none absolute inset-x-40 flex items-center justify-center gap-1.5 text-sm"
        data-testid="titlebar-context"
      >
        {tab?.connectionName ? (
          <>
            {tab.environment ? (
              <span
                aria-hidden
                className="size-1.5 shrink-0 rounded-full"
                style={{ background: envColor(tab.environment, tab.environmentColor) }}
              />
            ) : null}
            <span className="truncate font-medium text-primary">{tab.connectionName}</span>
            {database ? (
              <>
                <span className="text-tertiary">/</span>
                <span className="truncate text-secondary">{database}</span>
              </>
            ) : null}
          </>
        ) : (
          <span className="font-medium text-secondary">SQL Studio</span>
        )}
      </div>

      <div className="ml-auto flex items-center pr-2">
        <Tooltip label="Settings" shortcut="CmdOrCtrl+,">
          <Button
            variant="ghost"
            size="icon"
            className="no-drag"
            aria-label="Settings"
            onClick={() => runCommand('app.settings')}
          >
            <Settings size={15} strokeWidth={1.75} />
          </Button>
        </Tooltip>
      </div>
    </header>
  );
}
