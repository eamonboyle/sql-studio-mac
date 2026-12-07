/** Starts, cancels and reports exports. Renderer side: only talks to main through IPC. */
import { ipc, IpcClientError } from '@shared/ipc/renderer/client';
import { getActiveTab, useTabsStore } from '@features/query-editor/renderer';
import type { ResultSetState } from '@features/query-execution/renderer';
import {
  exportCancel,
  exportCsv,
  exportProgress,
  exportReveal,
  exportXlsx,
  type CsvExportOptions,
  type ExportCsvSaved,
  type ExportXlsxSaved,
} from '../contracts';
import { useExportsStore } from './exportsStore';

export interface ExportTarget {
  tabId: string;
  executionId: string;
}

/** What stopped row storage for a truncated export: the preview limit or a memory budget in main. */
export type TruncationLimit = 'preview' | 'memory';

/** 'memory' when a truncated set holds fewer rows than the execution's preview limit. */
export function truncationLimit(
  sets: ReadonlyArray<Pick<ResultSetState, 'truncated' | 'rows'>>,
  previewLimit: number,
): TruncationLimit {
  return sets.some((s) => s.truncated && s.rows.length < previewLimit) ? 'memory' : 'preview';
}

const n = (value: number) => value.toLocaleString('en-US');
const rows = (count: number) => `${n(count)} ${count === 1 ? 'row' : 'rows'}`;

export function previewNote(set: Pick<ResultSetState, 'truncated' | 'received' | 'rows'>): string | null {
  return set.truncated ? `${n(set.rows.length)} of ${n(set.received)} rows` : null;
}

function newExportId(): string {
  return globalThis.crypto.randomUUID();
}

function tabTitle(tabId: string): string | undefined {
  return useTabsStore.getState().tabs.find((t) => t.id === tabId)?.title ?? getActiveTab()?.title;
}

function reveal(path: string): { label: string; run: () => void } {
  return { label: 'Show in Finder', run: () => void ipc.invoke(exportReveal, { path }).catch(() => undefined) };
}

export function csvToast(res: ExportCsvSaved, limit: TruncationLimit) {
  const preview = res.truncated
    ? `Exported ${n(res.rowsWritten)} rows (${limit} limit — ${n(res.receivedRows)} rows were returned)`
    : null;
  return {
    tone: 'success' as const,
    title: preview ?? `Exported ${rows(res.rowsWritten)} to ${res.fileName}`,
    detail: preview ? `Saved as ${res.fileName}.` : undefined,
    action: reveal(res.path),
  };
}

export function xlsxToast(res: ExportXlsxSaved, limit: TruncationLimit) {
  const sets = res.sheetNames.length;
  const clipped =
    res.truncatedCells > 0
      ? `${n(res.truncatedCells)} ${res.truncatedCells === 1 ? 'cell' : 'cells'} longer than 32,767 characters ${res.truncatedCells === 1 ? 'was' : 'were'} shortened (Excel limit)`
      : null;
  const previewed = res.truncatedSheets.length > 0;
  const title = previewed
    ? `Exported ${rows(res.rowsWritten)} (${limit} limit — ${n(res.receivedRows)} rows were returned)`
    : sets > 1
      ? `Exported ${sets} result sets (${rows(res.rowsWritten)}) to ${res.fileName}`
      : `Exported ${rows(res.rowsWritten)} to ${res.fileName}`;
  return {
    tone: 'success' as const,
    title,
    detail:
      [previewed ? `Saved as ${res.fileName}.` : null, clipped ? `${clipped}.` : null].filter(Boolean).join(' ') ||
      undefined,
    action: reveal(res.path),
  };
}

async function track<T extends { status: string }>(
  target: ExportTarget,
  kind: 'csv' | 'xlsx',
  run: (exportId: string) => Promise<T>,
  toast: (
    res: Exclude<T, { status: 'cancelled' }>,
  ) => Parameters<ReturnType<typeof useExportsStore.getState>['pushToast']>[0],
): Promise<void> {
  const store = useExportsStore.getState();
  if (store.active[target.tabId]) return;
  const exportId = newExportId();
  store.start({ exportId, tabId: target.tabId, kind, writing: false, rowsWritten: 0, totalRows: 0, cancelling: false });
  try {
    const res = await run(exportId);
    const cancelRequested = useExportsStore.getState().active[target.tabId]?.cancelling;
    if (res.status === 'cancelled') {
      if (cancelRequested)
        useExportsStore.getState().pushToast({ tone: 'info', title: 'Export cancelled. No file was written.' });
    } else {
      useExportsStore.getState().pushToast(toast(res as Exclude<T, { status: 'cancelled' }>));
    }
  } catch (err) {
    const message = err instanceof IpcClientError ? err.message : 'Export failed.';
    useExportsStore.getState().pushToast({ tone: 'error', title: message });
  } finally {
    useExportsStore.getState().finish(target.tabId, exportId);
  }
}

export function exportCurrentToCsv(
  target: ExportTarget,
  resultIndex: number,
  options: CsvExportOptions,
  limit: TruncationLimit = 'preview',
): Promise<void> {
  return track(
    target,
    'csv',
    (exportId) =>
      ipc.invoke(exportCsv, { ...target, exportId, tabTitle: tabTitle(target.tabId), resultIndex, options }),
    (res) => csvToast(res, limit),
  );
}

export function exportToXlsx(
  target: ExportTarget,
  resultIndexes: number[] | 'all',
  limit: TruncationLimit = 'preview',
): Promise<void> {
  return track(
    target,
    'xlsx',
    (exportId) => ipc.invoke(exportXlsx, { ...target, exportId, tabTitle: tabTitle(target.tabId), resultIndexes }),
    (res) => xlsxToast(res, limit),
  );
}

export function cancelExport(tabId: string): void {
  const active = useExportsStore.getState().active[tabId];
  if (!active || active.cancelling) return;
  useExportsStore.getState().patch(tabId, { cancelling: true });
  void ipc.invoke(exportCancel, { exportId: active.exportId }).catch(() => undefined);
}

export function subscribeExportProgress(): () => void {
  return ipc.on(exportProgress, (p) => {
    const { active, patch } = useExportsStore.getState();
    const tabId = Object.keys(active).find((id) => active[id]?.exportId === p.exportId);
    if (tabId) patch(tabId, { writing: true, rowsWritten: p.rowsWritten, totalRows: p.totalRows });
  });
}
