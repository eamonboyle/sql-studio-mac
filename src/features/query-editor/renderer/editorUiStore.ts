/** Editor UI state that isn't per-tab metadata: cursor position, word wrap, pending dialogs. */
import { create } from 'zustand';

export interface CursorInfo {
  line: number;
  column: number;
  /** Selected characters (0 = no selection). */
  selected: number;
}

export interface EditorNotice {
  message: string;
  kind: 'error' | 'info';
}

interface EditorUiState {
  wordWrap: boolean;
  /** Transient message shown above the editor (file errors, connection failures). */
  notice: EditorNotice | null;
  cursor: CursorInfo;
  /** Opens the toolbar connection menu (Run without a connection). */
  connectionMenuOpen: boolean;
  setWordWrap(on: boolean): void;
  setCursor(cursor: CursorInfo): void;
  setConnectionMenuOpen(open: boolean): void;
  setNotice(notice: EditorNotice | null): void;
}

export const useEditorUiStore = create<EditorUiState>((set) => ({
  wordWrap: false,
  notice: null,
  cursor: { line: 1, column: 1, selected: 0 },
  connectionMenuOpen: false,
  setWordWrap: (wordWrap) => set({ wordWrap }),
  setCursor: (cursor) => set({ cursor }),
  setConnectionMenuOpen: (connectionMenuOpen) => set({ connectionMenuOpen }),
  setNotice: (notice) => set({ notice }),
}));
