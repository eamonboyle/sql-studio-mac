import type { ReactNode } from 'react';
import { ENVIRONMENT_KINDS, ENVIRONMENT_LABELS, envColor, type EnvironmentKind } from '@shared/environment';
import { cn } from '@shared/ui';
import { ToggleGroup } from 'radix-ui';

/** Right-aligned label column + control column. Hints and errors sit under the control. */
export function FieldRow({
  label,
  htmlFor,
  hint,
  error,
  children,
  align = 'center',
}: {
  label?: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  error?: string;
  children: ReactNode;
  align?: 'center' | 'start';
}) {
  return (
    <>
      <label
        htmlFor={htmlFor}
        className={cn(
          'pr-0.5 text-right text-sm text-secondary',
          align === 'center' ? 'self-start pt-1' : 'self-start pt-0.5',
        )}
      >
        {label}
      </label>
      <div className="min-w-0">
        {children}
        {error ? (
          <p className="mt-1 text-xs text-error" role="alert" id={htmlFor ? `${htmlFor}-error` : undefined}>
            {error}
          </p>
        ) : hint ? (
          <div className="mt-1 text-xs text-tertiary">{hint}</div>
        ) : null}
      </div>
    </>
  );
}

/** Hairline between field groups, spanning both columns. */
export function GroupDivider() {
  return <div className="col-span-2 my-1 h-px bg-subtle" aria-hidden />;
}

export function EnvDot({ kind, color, className }: { kind: EnvironmentKind; color?: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn('inline-block size-1.5 shrink-0 rounded-full', className)}
      style={{ background: envColor(kind, color) }}
    />
  );
}

/** Environment picker: segmented, each option carries its environment color. */
export function EnvironmentPicker({
  value,
  customColor,
  onChange,
}: {
  value: EnvironmentKind;
  customColor?: string;
  onChange: (kind: EnvironmentKind) => void;
}) {
  return (
    <ToggleGroup.Root
      type="single"
      aria-label="Environment"
      value={value}
      onValueChange={(v) => {
        if (v) onChange(v as EnvironmentKind);
      }}
      className="inline-flex h-6 w-full items-stretch rounded-control border border-default bg-input p-px"
    >
      {ENVIRONMENT_KINDS.map((kind) => (
        <ToggleGroup.Item
          key={kind}
          value={kind}
          className={cn(
            'inline-flex flex-1 items-center justify-center gap-1.5 rounded-[3px] px-1.5 text-sm whitespace-nowrap',
            'text-secondary outline-none hover:text-primary',
            'data-[state=on]:bg-raised data-[state=on]:text-primary data-[state=on]:shadow-[0_0_0_1px_var(--border-default)]',
            'focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-focus',
          )}
        >
          <EnvDot kind={kind} color={kind === 'custom' ? customColor : undefined} />
          {ENVIRONMENT_LABELS[kind]}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
