/**
 * database-explorer - main process entry. Registered from src/app/main/ipc.ts (after connections).
 *
 * Other main-process features (schema-inspector) share the cached metadata service:
 *   import { getExplorerMetadata } from '@features/database-explorer/main';
 */
import type { MainContext } from '@app/main/context';
import { getConnectionManager } from '@features/connections/main';
import {
  explorerChildren,
  explorerColumns,
  explorerCompletionItems,
  explorerDatabases,
  explorerObjects,
  explorerRefresh,
  explorerSearch,
} from '../contracts';
import { ExplorerMetadata } from './metadata';

export { ExplorerMetadata, MetadataCache, type MetadataRunner, type QueryParams, type Row } from './metadata';

let metadata: ExplorerMetadata | undefined;

/** The app-wide cached metadata service. Available once registerDatabaseExplorerIpc has run. */
export function getExplorerMetadata(): ExplorerMetadata {
  if (!metadata) throw new Error('ExplorerMetadata is not initialised: registerDatabaseExplorerIpc has not run.');
  return metadata;
}

export function registerDatabaseExplorerIpc(ctx: MainContext): void {
  const connections = getConnectionManager();
  const meta = new ExplorerMetadata(connections);
  metadata = meta;

  // Any state other than "connected" (disconnect, error, reconnecting) drops the profile's cache.
  connections.onStatusChange((status) => {
    if (status.state !== 'connected') meta.clearProfile(status.profileId);
  });

  ctx.handle(explorerDatabases, ({ profileId }) => meta.databases(profileId));
  ctx.handle(explorerObjects, ({ profileId, database, kind }) => meta.objects(profileId, database, kind));
  ctx.handle(explorerChildren, ({ profileId, database, objectId, kind }) =>
    meta.children(profileId, database, objectId, kind),
  );
  ctx.handle(explorerSearch, ({ profileId, database, text, limit }) => meta.search(profileId, database, text, limit));
  ctx.handle(explorerRefresh, ({ profileId, database }) => {
    meta.refresh(profileId, database);
    ctx.log.info('explorer.refresh', { scope: database === undefined ? 'profile' : 'database' });
  });
  ctx.handle(explorerCompletionItems, ({ profileId, database }) => meta.completionItems(profileId, database));
  ctx.handle(explorerColumns, ({ profileId, database, schema, name }) =>
    meta.columns(profileId, database, schema, name),
  );
}
