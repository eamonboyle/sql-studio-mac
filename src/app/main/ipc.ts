/**
 * IPC registration list. Every feature's main entry is registered here exactly once.
 * Feature owners do NOT need to edit this file: add handlers inside your register<Feature>Ipc.
 */
import { app } from 'electron';
import { appInfo } from '@app/contracts';
import { INVOKE_CHANNELS } from '@shared/ipc/channels';
import type { FeatureRegistrar, MainContext } from './context';
import { quitGuard } from './quit';
import { registerConnectionsIpc } from '@features/connections/main';
import { registerDatabaseExplorerIpc } from '@features/database-explorer/main';
import { registerSchemaInspectorIpc } from '@features/schema-inspector/main';
import { registerQueryEditorIpc } from '@features/query-editor/main';
import { registerQueryExecutionIpc } from '@features/query-execution/main';
import { registerQueryHistoryIpc } from '@features/query-history/main';
import { registerExportsIpc } from '@features/exports/main';
import { registerWorkspaceIpc } from '@features/workspace/main';
import { registerSettingsIpc } from '@features/settings/main';

function registerAppIpc(ctx: MainContext): void {
  ctx.handle(appInfo, () => ({
    name: app.getName(),
    version: app.getVersion(),
    platform: process.platform,
    isDev: ctx.env.isDev,
    isE2E: ctx.env.isE2E,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  }));
  quitGuard.attach(ctx);
}

export const FEATURE_REGISTRARS: readonly FeatureRegistrar[] = [
  registerAppIpc,
  registerSettingsIpc,
  registerWorkspaceIpc,
  registerConnectionsIpc,
  registerDatabaseExplorerIpc,
  registerSchemaInspectorIpc,
  registerQueryEditorIpc,
  registerQueryExecutionIpc,
  registerQueryHistoryIpc,
  registerExportsIpc,
];

/** Registers all handlers; warns about allowlisted channels nobody handles. */
export async function registerAllIpc(ctx: MainContext, handled: () => ReadonlySet<string>): Promise<void> {
  for (const register of FEATURE_REGISTRARS) {
    await register(ctx);
  }
  const missing = INVOKE_CHANNELS.filter((c) => !handled().has(c));
  if (missing.length > 0) ctx.log.warn('ipc.unhandled_channels', { channels: missing.join(',') });
}
