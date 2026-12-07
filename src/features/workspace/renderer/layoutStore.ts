import { create } from 'zustand';
import { ipc } from '@shared/ipc/renderer/client';
import {
  DEFAULT_LAYOUT,
  LAYOUT_LIMITS,
  workspaceGetLayout,
  workspaceSetLayout,
  type WorkspaceLayout,
} from '../contracts';

const PERSIST_DEBOUNCE_MS = 400;

interface LayoutState extends WorkspaceLayout {
  loaded: boolean;
  load(): Promise<void>;
  setExplorerWidth(width: number): void;
  toggleExplorer(): void;
  setEditorRatio(ratio: number): void;
  setInspectorRatio(ratio: number): void;
  setMaximized(target: WorkspaceLayout['maximized']): void;
  toggleMaximized(target: Exclude<WorkspaceLayout['maximized'], 'none'>): void;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

let persistTimer: ReturnType<typeof setTimeout> | undefined;
let pendingWrite: (() => Promise<void>) | undefined;

function snapshot(state: LayoutState): WorkspaceLayout {
  return {
    explorerWidth: state.explorerWidth,
    explorerCollapsed: state.explorerCollapsed,
    editorRatio: state.editorRatio,
    maximized: state.maximized,
    inspectorRatio: state.inspectorRatio,
  };
}

/** Writes a debounced layout change now (quit approves only after this, or the change is lost). */
export function flushLayout(): Promise<void> {
  clearTimeout(persistTimer);
  const write = pendingWrite;
  pendingWrite = undefined;
  return write ? write() : Promise.resolve();
}

export const useLayoutStore = create<LayoutState>((set, get) => {
  const persist = () => {
    if (!get().loaded) return;
    clearTimeout(persistTimer);
    pendingWrite = async () => {
      await ipc.invoke(workspaceSetLayout, snapshot(get())).catch((err: unknown) => {
        console.error('Failed to save layout', err);
      });
    };
    persistTimer = setTimeout(() => void flushLayout(), PERSIST_DEBOUNCE_MS);
  };
  const change = (partial: Partial<WorkspaceLayout>) => {
    set(partial);
    persist();
  };

  return {
    ...DEFAULT_LAYOUT,
    loaded: false,
    async load() {
      try {
        const layout = await ipc.invoke(workspaceGetLayout);
        set({ ...layout, loaded: true });
      } catch {
        set({ loaded: true });
      }
    },
    setExplorerWidth(width) {
      change({ explorerWidth: Math.round(clamp(width, LAYOUT_LIMITS.explorerMin, LAYOUT_LIMITS.explorerMax)) });
    },
    toggleExplorer() {
      change({ explorerCollapsed: !get().explorerCollapsed });
    },
    setEditorRatio(ratio) {
      change({
        editorRatio: clamp(ratio, LAYOUT_LIMITS.editorRatioMin, LAYOUT_LIMITS.editorRatioMax),
        maximized: 'none',
      });
    },
    setInspectorRatio(ratio) {
      change({ inspectorRatio: clamp(ratio, LAYOUT_LIMITS.inspectorRatioMin, LAYOUT_LIMITS.inspectorRatioMax) });
    },
    setMaximized(target) {
      change({ maximized: target });
    },
    toggleMaximized(target) {
      change({ maximized: get().maximized === target ? 'none' : target });
    },
  };
});
