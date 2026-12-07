/**
 * Keeps tab metadata in step with other features:
 * - connection profiles -> denormalised name/server/environment on each tab (profile removed ->
 *   the tab loses its context rather than pointing at nothing);
 * - query-execution sessions -> tab.database follows the live session database (USE in a script);
 * - connection status and explorer Refresh -> completion metadata prefetch / invalidation.
 * Only ever updates the tab the change belongs to.
 */
import { profileAddress } from '@features/connections/contracts';
import { useConnectionsStore } from '@features/connections/renderer';
import { useExplorerStore } from '@features/database-explorer/renderer';
import { prefetchCompletion } from './completionProvider';
import { subscribeSessions } from './execution';
import { invalidateDatabase, invalidateProfile } from './metadataCache';
import { getActiveTab, useTabsStore } from './tabsStore';

function syncProfiles(): void {
  const { profiles, loaded } = useConnectionsStore.getState();
  if (!loaded) return;
  const store = useTabsStore.getState();
  for (const tab of store.tabs) {
    if (!tab.profileId) continue;
    const profile = profiles.find((p) => p.id === tab.profileId);
    if (!profile) {
      store.setContext(tab.id, {});
      continue;
    }
    store.updateTab(tab.id, {
      connectionName: profile.name,
      server: profileAddress(profile),
      environment: profile.environment,
      environmentColor: profile.environment === 'custom' ? profile.environmentColor : undefined,
    });
  }
}

export function startEditorSync(): () => void {
  syncProfiles();
  const offs = [
    useConnectionsStore.subscribe((s, prev) => {
      if (s.profiles !== prev.profiles || s.loaded !== prev.loaded) syncProfiles();
      if (s.statuses !== prev.statuses) {
        for (const [id, status] of Object.entries(s.statuses)) {
          const was = prev.statuses[id]?.state;
          if (status.state !== 'connected' && was === 'connected') invalidateProfile(id);
          if (status.state === 'connected' && was !== 'connected') {
            const active = getActiveTab();
            if (active?.profileId === id) prefetchCompletion(id, active.database);
          }
        }
      }
    }),
    useExplorerStore.subscribe((s, prev) => {
      const refresh = s.lastRefresh;
      if (!refresh || refresh === prev.lastRefresh) return;
      invalidateDatabase(refresh.profileId, refresh.database);
      const active = getActiveTab();
      if (active?.profileId === refresh.profileId) prefetchCompletion(active.profileId, active.database);
    }),
    useTabsStore.subscribe((s, prev) => {
      if (s.tabs !== prev.tabs) {
        const needsSync = s.tabs.some((t) => t.profileId && !t.connectionName);
        if (needsSync) syncProfiles();
      }
      if (s.activeTabId !== prev.activeTabId) {
        const active = getActiveTab();
        prefetchCompletion(active?.profileId, active?.database);
      }
    }),
    subscribeSessions((sessions) => {
      const store = useTabsStore.getState();
      for (const tab of store.tabs) {
        const session = sessions[tab.id];
        if (session?.database && session.profileId === tab.profileId && session.database !== tab.database) {
          store.updateTab(tab.id, { database: session.database });
        }
      }
    }),
  ];
  return () => offs.forEach((off) => off());
}
