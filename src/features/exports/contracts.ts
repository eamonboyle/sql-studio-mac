/**
 * exports contracts. Isomorphic: zod + types only. The renderer never sends file paths: main shows the
 * save dialog. `exportId` is chosen by the renderer so it can cancel and follow progress while the
 * invoke is still pending.
 */
import { z } from 'zod';
import { defineEvent, defineInvoke, output, payload } from '@shared/ipc/contract';

export const CSV_DELIMITERS = [',', ';', '\t', '|'] as const;

export const csvOptionsSchema = z.object({
  delimiter: z.enum(CSV_DELIMITERS),
  includeHeaders: z.boolean(),
  bom: z.boolean(),
  /** Text written for NULL ('' or 'NULL'). */
  nullAs: z.string().max(16),
  formulaProtection: z.boolean(),
});
export type CsvExportOptions = z.infer<typeof csvOptionsSchema>;

export const DEFAULT_CSV_OPTIONS: CsvExportOptions = {
  delimiter: ',',
  includeHeaders: true,
  bom: false,
  nullAs: '',
  formulaProtection: true,
};

const target = {
  exportId: z.string().min(1).max(64),
  tabId: z.string().min(1),
  executionId: z.string().min(1),
  /** Only used to suggest a file name. */
  tabTitle: z.string().max(200).optional(),
};

export interface ExportCsvSaved {
  status: 'saved';
  path: string;
  fileName: string;
  rowsWritten: number;
  bytes: number;
  /** The exported rows are a preview-limited subset of `receivedRows`. */
  truncated: boolean;
  receivedRows: number;
}

export interface ExportXlsxSaved {
  status: 'saved';
  path: string;
  fileName: string;
  rowsWritten: number;
  bytes: number;
  sheetNames: string[];
  truncatedSheets: string[];
  /** Cells shortened to Excel's 32,767 character limit. */
  truncatedCells: number;
  /** Rows the server returned beyond what was stored (preview limit), summed over exported sheets. */
  receivedRows: number;
}

export interface ExportCancelled {
  status: 'cancelled';
}

export const exportCsv = defineInvoke(
  'exports:csv',
  z.object({ ...target, resultIndex: z.number().int().min(0), options: csvOptionsSchema }),
  output<ExportCsvSaved | ExportCancelled>(),
);

export const exportXlsx = defineInvoke(
  'exports:xlsx',
  z.object({
    ...target,
    resultIndexes: z.union([z.literal('all'), z.array(z.number().int().min(0)).min(1).max(256)]),
  }),
  output<ExportXlsxSaved | ExportCancelled>(),
);

export const exportCancel = defineInvoke(
  'exports:cancel',
  z.object({ exportId: z.string().min(1).max(64) }),
  output<{ cancelled: boolean }>(),
);

/** Reveals a file this app just exported (main keeps an allowlist; anything else is refused). */
export const exportReveal = defineInvoke(
  'exports:reveal',
  z.object({ path: z.string().min(1) }),
  output<{ revealed: boolean }>(),
);

export interface ExportProgress {
  exportId: string;
  rowsWritten: number;
  totalRows: number;
}
export const exportProgress = defineEvent('exports:progress', payload<ExportProgress>());

export const EXPORT_STALE_MESSAGE = 'These results are no longer available. Run the query again to export.';
