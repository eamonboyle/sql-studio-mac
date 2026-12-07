import { useState } from 'react';
import { Button, Checkbox, Dialog, DialogContent, SegmentedControl } from '@shared/ui';
import { CSV_DELIMITERS, type CsvExportOptions } from '../contracts';

const DELIMITER_LABELS: Record<CsvExportOptions['delimiter'], string> = {
  ',': 'Comma',
  ';': 'Semicolon',
  '\t': 'Tab',
  '|': 'Pipe',
};

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="text-xs font-medium text-secondary">{label}</div>
      {children}
    </div>
  );
}

function Check({
  id,
  checked,
  onChange,
  label,
  help,
}: {
  id: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  help: string;
}) {
  return (
    <div className="flex items-start gap-2">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} className="mt-0.5" />
      <label htmlFor={id} className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm text-primary">{label}</span>
        <span className="text-xs leading-snug text-secondary">{help}</span>
      </label>
    </div>
  );
}

interface CsvOptionsDialogProps {
  open: boolean;
  initial: CsvExportOptions;
  onCancel: () => void;
  onConfirm: (options: CsvExportOptions) => void;
}

/** The form mounts per opening, so it always starts from the remembered options. */
export function CsvOptionsDialog({ open, ...props }: CsvOptionsDialogProps) {
  return open ? <CsvOptionsForm {...props} /> : null;
}

function CsvOptionsForm({ initial, onCancel, onConfirm }: Omit<CsvOptionsDialogProps, 'open'>) {
  const [options, setOptions] = useState(initial);
  const set = <K extends keyof CsvExportOptions>(key: K, value: CsvExportOptions[K]) =>
    setOptions((o) => ({ ...o, [key]: value }));

  return (
    <Dialog open onOpenChange={(next) => !next && onCancel()}>
      <DialogContent
        title="Export to CSV"
        width={460}
        data-testid="csv-options"
        footer={
          <>
            <Button onClick={onCancel}>Cancel</Button>
            <Button variant="primary" autoFocus onClick={() => onConfirm(options)}>
              Choose file…
            </Button>
          </>
        }
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'BUTTON') {
            e.preventDefault();
            onConfirm(options);
          }
        }}
      >
        <div className="flex flex-col gap-4">
          <Field label="Delimiter">
            <SegmentedControl
              ariaLabel="Delimiter"
              value={options.delimiter}
              onChange={(v) => set('delimiter', v)}
              options={CSV_DELIMITERS.map((d) => ({ value: d, label: DELIMITER_LABELS[d] }))}
              className="self-start"
            />
          </Field>
          <Field label="NULL values">
            <SegmentedControl
              ariaLabel="NULL as"
              value={options.nullAs === '' ? 'empty' : 'text'}
              onChange={(v) => set('nullAs', v === 'empty' ? '' : 'NULL')}
              options={[
                { value: 'empty', label: 'Empty' },
                { value: 'text', label: 'NULL text' },
              ]}
              className="self-start"
            />
          </Field>
          <div className="flex flex-col gap-3">
            <Check
              id="csv-headers"
              checked={options.includeHeaders}
              onChange={(v) => set('includeHeaders', v)}
              label="Include column headers"
              help="Writes the column names as the first row."
            />
            <Check
              id="csv-bom"
              checked={options.bom}
              onChange={(v) => set('bom', v)}
              label="UTF-8 BOM"
              help="Helps Excel on Windows detect UTF-8."
            />
            <Check
              id="csv-formulas"
              checked={options.formulaProtection}
              onChange={(v) => set('formulaProtection', v)}
              label="Protect against spreadsheet formulas"
              help="Prefixes values that start with =, +, - or @ with an apostrophe so spreadsheet apps don't run them as formulas. Turn off to export raw data exactly."
            />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
