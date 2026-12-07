import type { ComponentProps } from 'react';
import { Checkbox as Primitive } from 'radix-ui';
import { Check } from 'lucide-react';
import { cn } from './cn';

export function Checkbox({ className, ...props }: ComponentProps<typeof Primitive.Root>) {
  return (
    <Primitive.Root
      className={cn(
        'inline-flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border border-strong bg-input outline-none',
        'data-[state=checked]:border-accent data-[state=checked]:bg-accent data-[state=checked]:text-accent-fg',
        'focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-focus disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <Primitive.Indicator>
        <Check size={11} strokeWidth={2.5} />
      </Primitive.Indicator>
    </Primitive.Root>
  );
}
