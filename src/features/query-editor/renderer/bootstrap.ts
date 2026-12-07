/** One-time query-editor startup: tab restore, cross-feature sync and the `run` hook for openQueryTab. */
import { setOpenTabRunHandler } from './api';
import { runTab } from './actions';
import { restoreTabs } from './persistence';
import { startEditorSync } from './sync';

export function startQueryEditor(): () => void {
  setOpenTabRunHandler(runTab);
  const stopSync = startEditorSync();
  void restoreTabs();
  return () => {
    stopSync();
    setOpenTabRunHandler(undefined);
  };
}
