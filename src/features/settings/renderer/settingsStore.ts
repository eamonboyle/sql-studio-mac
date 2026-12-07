import { create } from 'zustand';
import { ipc } from '@shared/ipc/renderer/client';
import {
  DEFAULT_SETTINGS,
  settingsChanged,
  settingsGet,
  settingsUpdate,
  type Settings,
  type SettingsPatch,
} from '../contracts';

interface SettingsState {
  settings: Settings;
  loaded: boolean;
  dialogOpen: boolean;
  load(): Promise<void>;
  update(patch: SettingsPatch): Promise<void>;
  setDialogOpen(open: boolean): void;
}

export const useSettingsStore = create<SettingsState>((set) => ({
  settings: { ...DEFAULT_SETTINGS },
  loaded: false,
  dialogOpen: false,
  async load() {
    const settings = await ipc.invoke(settingsGet);
    set({ settings, loaded: true });
  },
  async update(patch) {
    const settings = await ipc.invoke(settingsUpdate, patch);
    set({ settings });
  },
  setDialogOpen(open) {
    set({ dialogOpen: open });
  },
}));

/** Keeps the store in sync with changes made elsewhere (e.g. another window, main). */
export function subscribeSettingsChanges(): () => void {
  return ipc.on(settingsChanged, (settings) => useSettingsStore.setState({ settings }));
}
