/**
 * query-history - main process entry. Registered from src/app/main/ipc.ts.
 * Records finished executions (SQL text + metadata, never results) when BOTH settings.historyEnabled
 * and the profile's historyEnabled are on. See ../README.md.
 */
import type { MainContext } from '@app/main/context';
import { getConnectionManager } from '@features/connections/main';
import { onExecutionFinished } from '@features/query-execution/main';
import { loadSettings } from '@features/settings/main';
import { historyChanged, historyClear, historyDelete, historyList } from '../contracts';
import { HistoryStore } from './store';

export { HistoryStore } from './store';
export type { HistoryPolicy, HistoryRecordInput, HistoryStoreDeps, RecordOutcome } from './store';

export function registerQueryHistoryIpc(ctx: MainContext): void {
  const store = new HistoryStore({
    storage: ctx.storage,
    getPolicy: async () => {
      const s = await loadSettings(ctx.storage);
      return { enabled: s.historyEnabled, limit: s.historyLimit };
    },
    getProfile: (id) => getConnectionManager().getProfile(id),
    log: (event, meta) => ctx.log.warn(event, meta),
    onChange: (total) => ctx.emit(historyChanged, { total }),
  });

  onExecutionFinished((info) => {
    void store
      .record({
        sql: info.sql,
        profileId: info.profileId,
        database: info.database,
        startedAt: info.startedAt,
        durationMs: info.durationMs,
        status: info.status,
        ...(info.rowsAffected !== undefined ? { rowsAffected: info.rowsAffected } : {}),
      })
      .catch((err: unknown) =>
        ctx.log.warn('history.record_failed', { message: err instanceof Error ? err.message : String(err) }),
      );
  });
  ctx.onShutdown(() => store.flush());

  ctx.handle(historyList, (input) => store.list(input));
  ctx.handle(historyDelete, ({ id }) => store.delete(id));
  ctx.handle(historyClear, () => store.clear());
}
