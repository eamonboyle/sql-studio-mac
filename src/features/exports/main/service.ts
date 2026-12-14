/** Export orchestration (Electron-free: the dialog, results source and progress sink are injected). */
import { basename, dirname, join, resolve } from 'node:path';
import { IpcError } from '@shared/ipc/errors';
import type { CellValue, ColumnInfo } from '@features/query-execution/contracts';
import {
  EXPORT_STALE_MESSAGE,
  type CsvExportOptions,
  type ExportCancelled,
  type ExportCsvSaved,
  type ExportProgress,
  type ExportXlsxSaved,
} from '../contracts';
import { writeCsv } from './csv';

export interface StoredResultSet {
  columns: ColumnInfo[];
  rows: CellValue[][];
  received: number;
  truncated: boolean;
  done: boolean;
}

export interface SaveDialogRequest {
  title: string;
  defaultPath: string;
  filters: Array<{ name: string; extensions: string[] }>;
}

export interface ExportServiceDeps {
  getResults(tabId: string, executionId: string): StoredResultSet[] | undefined;
  /** Resolves the chosen path, or undefined when the user cancelled. */
  showSaveDialog(request: SaveDialogRequest): Promise<string | undefined>;
  emitProgress(progress: ExportProgress): void;
  defaultDirectory(): string;
  showItemInFolder(path: string): void;
  log: {
    info(event: string, data?: Record<string, unknown>): void;
    warn(event: string, data?: Record<string, unknown>): void;
  };
}

const CHUNK_ROWS = 2000;
const PROGRESS_INTERVAL_MS = 100;
const MAX_REVEALABLE = 50;

export function sanitizeFileStem(name: string | undefined): string {
  const cleaned = (name ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80)
    .trim();
  return cleaned || 'Query';
}

function stale(): IpcError {
  return new IpcError({ code: 'results_unavailable', kind: 'validation', message: EXPORT_STALE_MESSAGE });
}

function badIndex(i: number): IpcError {
  return new IpcError({ code: 'result_not_found', kind: 'validation', message: `Result set ${i + 1} does not exist.` });
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function failure(err: unknown): IpcError {
  const message = err instanceof Error ? err.message : String(err);
  const code = (err as NodeJS.ErrnoException)?.code;
  const known: Record<string, string> = {
    EACCES: 'SQL Studio does not have permission to write to that location.',
    EPERM: 'SQL Studio does not have permission to write to that location.',
    ENOENT: 'The destination folder does not exist.',
    ENOSPC: 'There is not enough disk space to save the export.',
    EROFS: 'That location is read-only.',
    EISDIR: 'The destination is a folder, not a file.',
  };
  return new IpcError({
    code: 'export_failed',
    kind: 'internal',
    message: `Export failed: ${(code && known[code]) || message}`,
  });
}

/** Yields rows in chunks and lets the event loop run between them (cancel, IPC, painting). */
async function* chunked(rows: CellValue[][]): AsyncGenerator<CellValue[][]> {
  for (let i = 0; i < rows.length; i += CHUNK_ROWS) {
    yield rows.slice(i, i + CHUNK_ROWS);
    await new Promise<void>((r) => setImmediate(r));
  }
}

export class ExportService {
  private readonly running = new Map<string, AbortController>();
  private readonly revealable = new Set<string>();
  private lastDirectory: string | undefined;

  constructor(private readonly deps: ExportServiceDeps) {}

  private resultsFor(tabId: string, executionId: string): StoredResultSet[] {
    const results = this.deps.getResults(tabId, executionId);
    if (!results) throw stale();
    return results;
  }

  private begin(exportId: string): AbortController {
    if (this.running.has(exportId)) {
      throw new IpcError({ code: 'export_busy', kind: 'validation', message: 'This export is already running.' });
    }
    const controller = new AbortController();
    this.running.set(exportId, controller);
    return controller;
  }

  private async choosePath(stem: string, ext: 'csv' | 'xlsx'): Promise<string | undefined> {
    const picked = await this.deps.showSaveDialog({
      title: ext === 'csv' ? 'Export to CSV' : 'Export to Excel',
      defaultPath: join(this.lastDirectory ?? this.deps.defaultDirectory(), `${stem}.${ext}`),
      filters:
        ext === 'csv'
          ? [{ name: 'CSV (comma-separated values)', extensions: ['csv'] }]
          : [{ name: 'Excel workbook', extensions: ['xlsx'] }],
    });
    if (!picked) return undefined;
    const withExt = picked.toLowerCase().endsWith(`.${ext}`) ? picked : `${picked}.${ext}`;
    return resolve(withExt);
  }

  private remember(path: string): void {
    this.lastDirectory = dirname(path);
    this.revealable.add(path);
    if (this.revealable.size > MAX_REVEALABLE) this.revealable.delete(this.revealable.values().next().value as string);
  }

  private progress(exportId: string, totalRows: number): (p: { rowsWritten: number }) => void {
    let last = 0;
    return ({ rowsWritten }) => {
      const now = Date.now();
      if (now - last < PROGRESS_INTERVAL_MS && rowsWritten < totalRows) return;
      last = now;
      this.deps.emitProgress({ exportId, rowsWritten, totalRows });
    };
  }

  async exportCsv(input: {
    exportId: string;
    tabId: string;
    executionId: string;
    tabTitle?: string;
    resultIndex: number;
    options: CsvExportOptions;
  }): Promise<ExportCsvSaved | ExportCancelled> {
    const results = this.resultsFor(input.tabId, input.executionId);
    const set = results[input.resultIndex];
    if (!set) throw badIndex(input.resultIndex);
    const controller = this.begin(input.exportId);
    try {
      const path = await this.choosePath(
        `${sanitizeFileStem(input.tabTitle)} - Results ${input.resultIndex + 1}`,
        'csv',
      );
      if (!path) return { status: 'cancelled' };
      // Re-check after the dialog: the tab may have run again while it was open.
      const fresh = this.resultsFor(input.tabId, input.executionId)[input.resultIndex];
      if (!fresh) throw stale();
      const written = await writeCsv(
        path,
        { columns: fresh.columns, rows: chunked(fresh.rows) },
        input.options,
        this.progress(input.exportId, fresh.rows.length),
        controller.signal,
      );
      this.remember(path);
      this.deps.log.info('exports.csv_saved', { rows: written.rowsWritten, bytes: written.bytes });
      return {
        status: 'saved',
        path,
        fileName: basename(path),
        ...written,
        truncated: fresh.truncated,
        receivedRows: fresh.received,
      };
    } catch (err) {
      if (isAbort(err)) return { status: 'cancelled' };
      if (err instanceof IpcError) throw err;
      this.deps.log.warn('exports.csv_failed', { code: (err as NodeJS.ErrnoException)?.code ?? 'unknown' });
      throw failure(err);
    } finally {
      this.running.delete(input.exportId);
    }
  }

  async exportXlsx(input: {
    exportId: string;
    tabId: string;
    executionId: string;
    tabTitle?: string;
    resultIndexes: number[] | 'all';
  }): Promise<ExportXlsxSaved | ExportCancelled> {
    const results = this.resultsFor(input.tabId, input.executionId);
    const indexes = input.resultIndexes === 'all' ? results.map((_r, i) => i) : [...new Set(input.resultIndexes)];
    if (indexes.length === 0) throw stale();
    for (const i of indexes) if (!results[i]) throw badIndex(i);
    const controller = this.begin(input.exportId);
    try {
      const stem = sanitizeFileStem(input.tabTitle);
      const single = indexes.length === 1 ? indexes[0]! : undefined;
      const path = await this.choosePath(
        single === undefined ? `${stem} - Results` : `${stem} - Results ${single + 1}`,
        'xlsx',
      );
      if (!path) return { status: 'cancelled' };
      const { writeXlsx } = await import('./xlsx');
      const fresh = this.resultsFor(input.tabId, input.executionId);
      const chosen = indexes.map((i) => fresh[i]);
      if (chosen.some((s) => !s)) throw stale();
      const sets = chosen as StoredResultSet[];
      const total = sets.reduce((n, s) => n + s.rows.length, 0);
      const report = this.progress(input.exportId, total);
      const written = await writeXlsx(
        path,
        sets.map((s, n) => ({
          name: `Results ${indexes[n]! + 1}`,
          columns: s.columns,
          rows: chunked(s.rows),
          truncated: s.truncated,
        })),
        report,
        controller.signal,
      );
      this.remember(path);
      this.deps.log.info('exports.xlsx_saved', {
        rows: written.rowsWritten,
        sheets: sets.length,
        bytes: written.bytes,
      });
      return {
        status: 'saved',
        path,
        fileName: basename(path),
        ...written,
        receivedRows: sets.reduce((n, s) => n + s.received, 0),
      };
    } catch (err) {
      if (isAbort(err)) return { status: 'cancelled' };
      if (err instanceof IpcError) throw err;
      this.deps.log.warn('exports.xlsx_failed', { code: (err as NodeJS.ErrnoException)?.code ?? 'unknown' });
      throw failure(err);
    } finally {
      this.running.delete(input.exportId);
    }
  }

  cancel(exportId: string): boolean {
    const controller = this.running.get(exportId);
    controller?.abort();
    return Boolean(controller);
  }

  reveal(path: string): boolean {
    const resolved = resolve(path);
    if (!this.revealable.has(resolved)) return false;
    this.deps.showItemInFolder(resolved);
    return true;
  }
}
