import { useId, useState, type ReactNode } from 'react';
import { Minus, Plus } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogContent,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  cn,
} from '@shared/ui';

export function Group({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="mb-5 last:mb-0">
      {title ? <h3 className="pb-1 text-xs font-medium text-tertiary">{title}</h3> : null}
      <div className="divide-y divide-subtle">{children}</div>
    </section>
  );
}

export function Row({
  label,
  hint,
  children,
  stacked,
  labelId,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
  /** Control below the label instead of beside it (long free-text controls). */
  stacked?: boolean;
  labelId?: string;
}) {
  return (
    <div className={cn('flex gap-6 py-2.5', stacked ? 'flex-col' : 'min-h-10 items-center justify-between')}>
      <div className="min-w-0">
        <div id={labelId} className="text-sm text-primary">
          {label}
        </div>
        {hint ? <div className="max-w-[360px] pt-0.5 text-xs text-secondary">{hint}</div> : null}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

export interface Choice {
  value: string;
  label: string;
}

/** Radix Select needs non-empty string values; callers map to/from their own types. */
export function SelectField({
  value,
  options,
  onChange,
  ariaLabel,
  width = 160,
  disabled,
}: {
  value: string;
  options: Choice[];
  onChange: (value: string) => void;
  ariaLabel: string;
  width?: number;
  disabled?: boolean;
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger aria-label={ariaLabel} style={{ width }} className="h-6">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Integer input that commits on Enter/blur, clamped to [min, max]. `scale` shows a
 * different unit than the stored one (e.g. 1000 for seconds stored as milliseconds).
 */
export function NumberField({
  value,
  min,
  max,
  onCommit,
  ariaLabel,
  scale = 1,
  width = 88,
  suffix,
}: {
  value: number;
  min: number;
  max: number;
  onCommit: (value: number) => void;
  ariaLabel: string;
  scale?: number;
  width?: number;
  suffix?: string;
}) {
  const shown = Math.round(value / scale).toLocaleString('en-US');
  // null = not editing: show the stored value.
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? shown;

  const commit = () => {
    setDraft(null);
    const parsed = Number(text.replace(/[\s,_]/g, ''));
    if (text.trim() === '' || !Number.isFinite(parsed)) return;
    const next = clamp(Math.round(parsed * scale), min, max);
    if (next !== value) onCommit(next);
  };

  return (
    <div className="flex items-center gap-1.5">
      <Input
        value={text}
        aria-label={ariaLabel}
        inputMode="numeric"
        className="text-right tabular-nums"
        style={{ width }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
        }}
      />
      {suffix ? <span className="text-xs text-secondary">{suffix}</span> : null}
    </div>
  );
}

export function Stepper({
  value,
  min,
  max,
  onChange,
  ariaLabel,
  suffix,
}: {
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  ariaLabel: string;
  suffix?: string;
}) {
  const id = useId();
  return (
    <div className="flex items-center gap-1.5" role="group" aria-labelledby={id}>
      <span id={id} className="sr-only">
        {ariaLabel}
      </span>
      <Button
        size="icon"
        aria-label={`Decrease ${ariaLabel.toLowerCase()}`}
        disabled={value <= min}
        onClick={() => onChange(clamp(value - 1, min, max))}
      >
        <Minus size={14} strokeWidth={1.75} />
      </Button>
      <span className="w-6 text-center text-sm tabular-nums" data-testid="stepper-value" aria-live="polite">
        {value}
      </span>
      <Button
        size="icon"
        aria-label={`Increase ${ariaLabel.toLowerCase()}`}
        disabled={value >= max}
        onClick={() => onChange(clamp(value + 1, min, max))}
      >
        <Plus size={14} strokeWidth={1.75} />
      </Button>
      {suffix ? <span className="text-xs text-secondary">{suffix}</span> : null}
    </div>
  );
}

/** Confirmation for destructive actions; the confirm button runs `onConfirm` then closes. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  body,
  confirmLabel,
  onConfirm,
  testId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  onConfirm: () => Promise<void> | void;
  testId: string;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent
        title={title}
        width={400}
        data-testid={testId}
        className="top-[24%]"
        footer={
          <>
            <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void Promise.resolve(onConfirm()).finally(() => {
                  setBusy(false);
                  onOpenChange(false);
                });
              }}
            >
              {confirmLabel}
            </Button>
          </>
        }
      >
        <p className="text-sm text-secondary">{body}</p>
      </DialogContent>
    </Dialog>
  );
}
