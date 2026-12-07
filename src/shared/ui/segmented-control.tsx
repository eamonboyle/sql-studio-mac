import type { ReactNode } from 'react';
import { ToggleGroup } from 'radix-ui';
import { cn } from './cn';

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
}

/** Small single-choice control (e.g. System | Dark | Light). */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  className,
}: {
  value: T;
  options: SegmentedOption<T>[];
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <ToggleGroup.Root
      type="single"
      aria-label={ariaLabel}
      value={value}
      onValueChange={(v) => {
        if (v) onChange(v as T);
      }}
      className={cn('inline-flex h-6 items-stretch rounded-control border border-default bg-input p-px', className)}
    >
      {options.map((o) => (
        <ToggleGroup.Item
          key={o.value}
          value={o.value}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-[3px] px-2.5 text-sm text-secondary outline-none',
            'hover:text-primary data-[state=on]:bg-raised data-[state=on]:text-primary',
            'data-[state=on]:shadow-[0_0_0_1px_var(--border-default)]',
            'focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-focus',
          )}
        >
          {o.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
