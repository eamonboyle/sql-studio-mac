/**
 * connections - main process entry. Registered from src/app/main/ipc.ts.
 *
 * Other main-process features use the shared ConnectionManager:
 *   import { getConnectionManager } from '@features/connections/main';
 *   const manager = getConnectionManager();
 * See ../README.md for the API and lifecycle rules.
 */
import type { MainContext } from '@app/main/context';
import {
  connectionsConnect,
  connectionsDelete,
  connectionsDisconnect,
  connectionsDuplicate,
  connectionsForgetAllPasswords,
  connectionsForgetPassword,
  connectionsList,
  connectionsSave,
  connectionsStatusChanged,
  connectionsStatuses,
  connectionsTest,
} from '../contracts';
import { CredentialStore } from './credentials';
import { ConnectionManager } from './manager';
import { ProfileStore } from './profiles';
import { createSafeStorageCipher } from './safe-storage';
import { ConnectionProfilesService } from './service';

export { ConnectionManager } from './manager';
export type {
  ConnectOptions,
  ConnectionManagerDeps,
  DisconnectListener,
  OpenConnectionOptions,
  StatusListener,
} from './manager';
export type { MetadataQueryOptions } from './metadata-session';
export type { Row, SqlParamValue, SqlParams } from './tds';
export { closeTediousConnection } from './tds';
export { mapRequestError } from './errors';
export { APP_NAME } from './tedious-config';

let manager: ConnectionManager | undefined;

/**
 * The app-wide ConnectionManager. Available once registerConnectionsIpc has run, which happens
 * before every other feature registrar (see FEATURE_REGISTRARS in src/app/main/ipc.ts).
 */
export function getConnectionManager(): ConnectionManager {
  if (!manager) throw new Error('ConnectionManager is not initialised: registerConnectionsIpc has not run.');
  return manager;
}

export async function registerConnectionsIpc(ctx: MainContext): Promise<void> {
  const profiles = await ProfileStore.load(ctx.storage, (event, meta) => ctx.log.warn(event, meta));
  const credentials = new CredentialStore(ctx.storage, createSafeStorageCipher());
  const connections = new ConnectionManager({
    profiles,
    credentials,
    log: ctx.log,
    onStatus: (status) => ctx.emit(connectionsStatusChanged, status),
  });
  manager = connections;
  const service = new ConnectionProfilesService({ profiles, credentials, manager: connections, log: ctx.log });

  ctx.onShutdown(() => connections.disconnectAll());

  ctx.handle(connectionsList, () => service.list());
  ctx.handle(connectionsSave, ({ profile, password }) => service.save(profile, password));
  ctx.handle(connectionsDelete, ({ id }) => service.delete(id));
  ctx.handle(connectionsDuplicate, ({ id }) => service.duplicate(id));
  ctx.handle(connectionsForgetPassword, ({ id }) => service.forgetPassword(id));
  ctx.handle(connectionsForgetAllPasswords, () => service.forgetAllPasswords());
  ctx.handle(connectionsTest, ({ profile, password, useSavedPassword }) =>
    service.test(profile, password, useSavedPassword),
  );
  ctx.handle(connectionsConnect, ({ id, password, remember }) => connections.connect(id, { password, remember }));
  ctx.handle(connectionsDisconnect, ({ id }) => connections.disconnect(id));
  ctx.handle(connectionsStatuses, () => connections.listStatuses());
}
