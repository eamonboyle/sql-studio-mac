import { useState } from 'react';
import { ChevronDown, Download, X } from 'lucide-react';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@shared/ui';
import type { ResultsToolbarContext } from '@features/query-results/renderer';
import { cancelExport, exportCurrentToCsv, exportToXlsx, previewNote, truncationLimit } from './actions';
import { CsvOptionsDialog } from './CsvOptionsDialog';
import { useExportsStore } from './exportsStore';

function ProgressChip({ tabId }: { tabId: string }) {
  const active = useExportsStore((s) => s.active[tabId]);
  if (!active) return null;
  const percent = active.totalRows > 0 ? Math.min(100, Math.floor((active.rowsWritten / active.totalRows) * 100)) : 0;
  const label = active.cancelling
    ? 'Cancelling…'
    : !active.writing
      ? 'Choose a file…'
      : `Exporting ${active.rowsWritten.toLocaleString('en-US')} of ${active.totalRows.toLocaleString('en-US')} rows`;
  return (
    <div
      className="flex items-center gap-1.5 px-1.5 text-xs text-secondary"
      data-testid="export-progress"
      role="status"
    >
      <span className="relative h-1 w-16 overflow-hidden rounded-full bg-hover" aria-hidden>
        <span className="absolute inset-y-0 left-0 bg-accent" style={{ width: `${active.writing ? percent : 0}%` }} />
      </span>
      <span className="tabular-nums">{label}</span>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Cancel export"
        onClick={() => cancelExport(tabId)}
        disabled={active.cancelling}
      >
        <X size={14} strokeWidth={1.75} />
      </Button>
    </div>
  );
}

function Note({ children }: { children: string | null }) {
  return children ? <span className="ml-auto pl-4 text-xs text-tertiary">{children}</span> : null;
}

export function ExportMenu({ tabId, execution, resultSet, running, copy }: ResultsToolbarContext) {
  const [csvOpen, setCsvOpen] = useState(false);
  const active = useExportsStore((s) => s.active[tabId]);
  const csvOptions = useExportsStore((s) => s.csvOptions);
  const setCsvOptions = useExportsStore((s) => s.setCsvOptions);
  const target = { tabId, executionId: execution.executionId };
  const exporting = Boolean(active);

  if (exporting) return <ProgressChip tabId={tabId} />;

  const disabled = running || !resultSet;
  const note = resultSet ? previewNote(resultSet) : null;
  const anyPreview = execution.resultSets.some((s) => s.truncated);
  const setCount = execution.resultSets.length;
  const currentLimit = truncationLimit(resultSet ? [resultSet] : [], execution.previewLimit);
  const allLimit = truncationLimit(execution.resultSets, execution.previewLimit);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <Button
            variant="ghost"
            size="sm"
            className="h-5 gap-1 px-1.5"
            aria-label="Export options"
            data-testid="export-menu"
          >
            <Download size={14} strokeWidth={1.75} />
            Export
            <ChevronDown size={14} strokeWidth={1.75} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-64">
          <DropdownMenuItem onSelect={() => setCsvOpen(true)}>
            Export current result set to CSV…
            <Note>{note}</Note>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => resultSet && void exportToXlsx(target, [resultSet.resultIndex], currentLimit)}
          >
            Export current result set to Excel…
            <Note>{note}</Note>
          </DropdownMenuItem>
          {setCount > 1 ? (
            <DropdownMenuItem onSelect={() => void exportToXlsx(target, 'all', allLimit)}>
              Export all result sets to Excel…
              <Note>{anyPreview ? 'includes previews' : null}</Note>
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem shortcut="CmdOrCtrl+C" onSelect={() => void copy('selection')}>
            Copy selected cells
          </DropdownMenuItem>
          <DropdownMenuItem shortcut="CmdOrCtrl+Shift+C" onSelect={() => void copy('selectionWithHeaders')}>
            Copy with headers
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <CsvOptionsDialog
        open={csvOpen}
        initial={csvOptions}
        onCancel={() => setCsvOpen(false)}
        onConfirm={(options) => {
          setCsvOpen(false);
          setCsvOptions(options);
          if (resultSet) void exportCurrentToCsv(target, resultSet.resultIndex, options, currentLimit);
        }}
      />
    </>
  );
}
