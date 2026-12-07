/**
 * query-history renderer entry. Other features import only from here.
 *
 *   clearQueryHistory()              delete all history entries (confirm with the user first)
 *   <SidebarViews explorer={...}/>   Explorer | History switch for the sidebar; registers `view.toggleHistory`
 */
export { clearQueryHistory } from './api';
export { SidebarViews } from './SidebarViews';
export { HistoryPanel, openHistoryEntry } from './HistoryPanel';
export { useHistoryStore } from './historyStore';
