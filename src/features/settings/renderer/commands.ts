import { registerCommand } from '@app/renderer/commands';
import { stepZoom } from '../contracts';
import { useSettingsStore } from './settingsStore';

/** View > Actual Size / Zoom In / Zoom Out: step settings.appZoom so the dialog and menu agree. */
export function registerSettingsCommands(): () => void {
  const zoom = (direction: 1 | -1 | 0) => () => {
    const { settings, update } = useSettingsStore.getState();
    const next = stepZoom(settings.appZoom, direction);
    if (next !== settings.appZoom) void update({ appZoom: next });
  };
  const offs = [
    registerCommand('view.zoomIn', zoom(1)),
    registerCommand('view.zoomOut', zoom(-1)),
    registerCommand('view.zoomReset', zoom(0)),
  ];
  return () => offs.forEach((off) => off());
}
