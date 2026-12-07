/**
 * Connections renderer API. Other features import only from here.
 *
 *   <ConnectionList renderChildren={(profileId) => <DatabaseTree profileId={profileId} />} />
 *   const entries = useConnections();            // [{ profile, status }]
 *   const status = useConnectionStatus(profileId);
 *   useConnectionsStore.getState().connect(profileId);
 *
 * `ConnectionDialog` is mounted once by the App shell and renders every connections dialog
 * (new/edit, password prompt, remove confirmation).
 */
export { ConnectionDialog } from './ConnectionDialog';
export { ConnectionList, type ConnectionListProps } from './ConnectionList';
export { EnvDot } from './fields';
export {
  subscribeConnectionStatus,
  useConnectionProfile,
  useConnectionStatus,
  useConnections,
  useConnectionsStore,
  type ConnectionEntry,
} from './connectionsStore';
