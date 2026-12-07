/**
 * exports - main process entry. Registered from src/app/main/ipc.ts.
 *
 * Shows the native save dialog (the renderer never sends paths), validates that the results are the tab's
 * latest execution (never re-runs SQL), and streams them through the CSV/XLSX writers. See ../README.md.
 */
import { app, dialog, shell } from 'electron';
import type { MainContext } from '@app/main/context';
import { getExecutionResults } from '@features/query-execution/main';
import { exportCancel, exportCsv, exportProgress, exportReveal, exportXlsx } from '../contracts';
import { ExportService } from './service';

export { ExportService, sanitizeFileStem } from './service';
export type { ExportServiceDeps, SaveDialogRequest, StoredResultSet } from './service';

export function registerExportsIpc(ctx: MainContext): void {
  const service = new ExportService({
    getResults: getExecutionResults,
    showSaveDialog: async (request) => {
      const win = ctx.getMainWindow();
      const options = {
        ...request,
        properties: ['createDirectory', 'showOverwriteConfirmation'] as Array<
          'createDirectory' | 'showOverwriteConfirmation'
        >,
      };
      const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
      return result.canceled || !result.filePath ? undefined : result.filePath;
    },
    emitProgress: (progress) => ctx.emit(exportProgress, progress),
    defaultDirectory: () => app.getPath('downloads'),
    showItemInFolder: (path) => shell.showItemInFolder(path),
    log: ctx.log,
  });

  ctx.handle(exportCsv, (input) => service.exportCsv(input));
  ctx.handle(exportXlsx, (input) => service.exportXlsx(input));
  ctx.handle(exportCancel, ({ exportId }) => ({ cancelled: service.cancel(exportId) }));
  ctx.handle(exportReveal, ({ path }) => ({ revealed: service.reveal(path) }));
}
