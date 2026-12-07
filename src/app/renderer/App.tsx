import { useEffect } from 'react';
import { TooltipProvider } from '@shared/ui';
import { ConnectionDialog, useConnectionsStore, subscribeConnectionStatus } from '@features/connections/renderer';
import { clearQueryHistory } from '@features/query-history/renderer';
import {
  SettingsDialog,
  registerSettingsCommands,
  subscribeSettingsChanges,
  useApplyTheme,
  useSettingsStore,
} from '@features/settings/renderer';
import { subscribeQueryEvents } from '@features/query-execution/renderer';
import { useLayoutStore } from '@features/workspace/renderer';
import { EditorDialogs, registerQueryEditorCommands, startQueryEditor } from '@features/query-editor/renderer';
import { startExports } from '@features/exports/renderer';
import { connectMenuCommands, registerCommand } from './commands';
import { cyclePane, focusPane, listenPaneKeys } from './panes';
import { subscribeQuitRequests } from './quit';
import { ShortcutsDialog, useShortcutsDialog } from './layout/ShortcutsDialog';
import { QuitDialog } from './layout/QuitDialog';
import { StatusBar } from './layout/StatusBar';
import { TitleBar } from './layout/TitleBar';
import { Workspace } from './layout/Workspace';

function useAppCommands() {
  useEffect(() => {
    const layout = useLayoutStore.getState;
    const offs = [
      connectMenuCommands(),
      registerQueryEditorCommands(),
      registerSettingsCommands(),
      registerCommand('app.settings', () => useSettingsStore.getState().setDialogOpen(true)),
      registerCommand('connection.new', () => useConnectionsStore.getState().openNewConnection()),
      registerCommand('view.toggleExplorer', () => layout().toggleExplorer()),
      registerCommand('view.maximizeEditor', () => layout().toggleMaximized('editor')),
      registerCommand('view.maximizeResults', () => layout().toggleMaximized('results')),
      registerCommand('view.restoreLayout', () => layout().setMaximized('none')),
      registerCommand('view.focusExplorer', () => void focusPane('explorer')),
      registerCommand('view.focusEditor', () => void focusPane('editor')),
      registerCommand('view.focusResults', () => void focusPane('results')),
      registerCommand('view.focusNextPane', () => cyclePane(1)),
      registerCommand('view.focusPreviousPane', () => cyclePane(-1)),
      registerCommand('help.keyboardShortcuts', () => useShortcutsDialog.getState().setOpen(true)),
      listenPaneKeys(),
    ];
    return () => offs.forEach((off) => off());
  }, []);
}

function useBootstrap() {
  useEffect(() => {
    const offs = [
      subscribeSettingsChanges(),
      subscribeConnectionStatus(),
      subscribeQueryEvents(),
      startQueryEditor(),
      startExports(),
      subscribeQuitRequests(),
    ];
    void useSettingsStore.getState().load();
    void useLayoutStore.getState().load();
    void useConnectionsStore.getState().load();
    return () => offs.forEach((off) => off());
  }, []);
}

export function App() {
  useBootstrap();
  useAppCommands();
  useApplyTheme();
  const settingsLoaded = useSettingsStore((s) => s.loaded);
  const layoutLoaded = useLayoutStore((s) => s.loaded);
  const ready = settingsLoaded && layoutLoaded;
  const savedPasswordCount = useConnectionsStore((s) => s.profiles.filter((p) => p.hasSavedPassword).length);
  const forgetAllPasswords = useConnectionsStore((s) => s.forgetAllPasswords);

  return (
    <TooltipProvider>
      <div className="flex h-full flex-col" data-ready={ready ? 'true' : 'false'} data-testid="app-shell">
        <TitleBar />
        <Workspace />
        <StatusBar />
      </div>
      <SettingsDialog privacy={{ clearHistory: clearQueryHistory, forgetAllPasswords, savedPasswordCount }} />
      <QuitDialog />
      <ConnectionDialog />
      <EditorDialogs />
      <ShortcutsDialog />
    </TooltipProvider>
  );
}
