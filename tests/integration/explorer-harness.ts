/**
 * Shared real-server harness for explorer + schema-inspector integration tests: an in-memory
 * ConnectionManager with an admin (sa) and a limited-login profile, and an ExplorerMetadata whose
 * runner counts catalog queries. Read-only unless a test explicitly guards a write.
 */
import { CredentialStore } from '@features/connections/main/credentials';
import { ConnectionManager } from '@features/connections/main/manager';
import { ProfileStore } from '@features/connections/main/profiles';
import { ConnectionProfilesService } from '@features/connections/main/service';
import { createFakeCipher, createMemoryStorage, silentLogger } from '@features/connections/main/testing';
import { ExplorerMetadata, type MetadataRunner } from '@features/database-explorer/main/metadata';
import { testServer } from './helpers';

export const LIMITED_USER = 'sqlstudio_limited';
export const limitedPassword = () => process.env.SQLSTUDIO_TEST_LIMITED_PASSWORD ?? 'SqlStudio_Limited_T3st!';

export interface Harness {
  manager: ConnectionManager;
  meta: ExplorerMetadata;
  adminId: string;
  limitedId: string;
  /** Catalog queries sent to SQL Server so far (cache misses only). */
  queries: () => number;
  close(): Promise<void>;
}

export async function createHarness(): Promise<Harness> {
  const env = testServer();
  const storage = createMemoryStorage();
  const profiles = await ProfileStore.load(storage);
  const credentials = new CredentialStore(storage, createFakeCipher());
  const manager = new ConnectionManager({ profiles, credentials, log: silentLogger });
  const service = new ConnectionProfilesService({ profiles, credentials, manager, log: silentLogger });
  const base = {
    server: env.server,
    port: env.port,
    authType: 'sql' as const,
    environment: 'local' as const,
    trustServerCertificate: env.trustCert,
    connectTimeoutMs: 5_000,
  };
  const admin = await service.save({ ...base, name: 'Admin', username: env.user });
  const limited = await service.save({ ...base, name: 'Limited', username: LIMITED_USER });
  await manager.connect(admin.id, { password: env.password });
  await manager.connect(limited.id, { password: limitedPassword() });

  let count = 0;
  const runner: MetadataRunner = {
    runMetadataQuery(profileId, sql, params, options) {
      count += 1;
      return manager.runMetadataQuery(profileId, sql, params, options);
    },
  };
  const meta = new ExplorerMetadata(runner);
  manager.onStatusChange((s) => {
    if (s.state !== 'connected') meta.clearProfile(s.profileId);
  });
  return {
    manager,
    meta,
    adminId: admin.id,
    limitedId: limited.id,
    queries: () => count,
    close: () => manager.disconnectAll(),
  };
}
