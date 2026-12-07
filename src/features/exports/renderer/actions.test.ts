import { describe, expect, it, vi } from 'vitest';

vi.mock('@features/query-editor/renderer', () => ({
  getActiveTab: () => undefined,
  useTabsStore: { getState: () => ({ tabs: [] }) },
}));
const { csvToast, xlsxToast } = await import('./actions');

describe('export toasts', () => {
  const saved = { status: 'saved' as const, path: '/x/a.csv', fileName: 'a.csv', bytes: 1 };

  it('names the memory limit, not the preview limit, when a memory budget cut the stored rows', () => {
    const csv = csvToast({ ...saved, rowsWritten: 540_000, truncated: true, receivedRows: 1_000_000 }, 'memory');
    expect(csv.title).toBe('Exported 540,000 rows (memory limit — 1,000,000 rows were returned)');
    const xlsx = xlsxToast(
      { ...saved, rowsWritten: 10, receivedRows: 20, sheetNames: ['R'], truncatedSheets: ['R'], truncatedCells: 0 },
      'memory',
    );
    expect(xlsx.title).toBe('Exported 10 rows (memory limit — 20 rows were returned)');
    expect(csvToast({ ...saved, rowsWritten: 10_000, truncated: true, receivedRows: 100_000 }, 'preview').title).toBe(
      'Exported 10,000 rows (preview limit — 100,000 rows were returned)',
    );
  });
});
