/**
 * schema-inspector - main process entry. Registered from src/app/main/ipc.ts (after database-explorer,
 * whose cached metadata service it uses: the profile's serial metadata connection, cleared on disconnect).
 */
import type { MainContext } from '@app/main/context';
import { getExplorerMetadata } from '@features/database-explorer/main';
import { inspectorRoutine, inspectorTable } from '../contracts';
import { loadRoutine, loadTable } from './inspector';

export { loadRoutine, loadTable } from './inspector';

export function registerSchemaInspectorIpc(ctx: MainContext): void {
  const meta = getExplorerMetadata();
  ctx.handle(inspectorTable, ({ profileId, database, schema, name }) =>
    loadTable(meta, profileId, database, schema, name),
  );
  ctx.handle(inspectorRoutine, ({ profileId, database, schema, name }) =>
    loadRoutine(meta, profileId, database, schema, name),
  );
}
