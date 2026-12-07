/** Export UI state: remembered CSV options (this session), running exports per tab, toasts. */
import { create } from 'zustand';
import { DEFAULT_CSV_OPTIONS, type CsvExportOptions } from '../contracts';

export interface ActiveExport {
  exportId: string;
  tabId: string;
  kind: 'csv' | 'xlsx';
  /** False until main reports the first progress (the save dialog may still be open). */
  writing: boolean;
  rowsWritten: number;
  totalRows: number;
  cancelling: boolean;
}

export interface Toast {
  id: number;
  tone: 'success' | 'error' | 'info';
  title: string;
  detail?: string;
  action?: { label: string; run: () => void };
}

interface ExportsState {
  csvOptions: CsvExportOptions;
  active: Record<string, ActiveExport | undefined>;
  toasts: Toast[];
  setCsvOptions(options: CsvExportOptions): void;
  start(exp: ActiveExport): void;
  patch(tabId: string, patch: Partial<ActiveExport>): void;
  finish(tabId: string, exportId: string): void;
  pushToast(toast: Omit<Toast, 'id'>): number;
  dismissToast(id: number): void;
}

let toastSeq = 0;

export const useExportsStore = create<ExportsState>((set) => ({
  csvOptions: DEFAULT_CSV_OPTIONS,
  active: {},
  toasts: [],
  setCsvOptions: (csvOptions) => set({ csvOptions }),
  start: (exp) => set((s) => ({ active: { ...s.active, [exp.tabId]: exp } })),
  patch: (tabId, patch) =>
    set((s) => {
      const current = s.active[tabId];
      return current ? { active: { ...s.active, [tabId]: { ...current, ...patch } } } : s;
    }),
  finish: (tabId, exportId) =>
    set((s) => {
      if (s.active[tabId]?.exportId !== exportId) return s;
      const active = { ...s.active };
      delete active[tabId];
      return { active };
    }),
  pushToast: (toast) => {
    const id = ++toastSeq;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { ...toast, id }] }));
    return id;
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));
