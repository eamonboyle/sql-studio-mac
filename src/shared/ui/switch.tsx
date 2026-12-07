import type { ComponentProps } from 'react';
import { Switch as Primitive } from 'radix-ui';
import { cn } from './cn';

export function Switch({ className, ...props }: ComponentProps<typeof Primitive.Root>) {
  return (
    <Primitive.Root
      className={cn(
        'inline-flex h-4 w-7 shrink-0 items-center rounded-full border border-default bg-pressed p-px outline-none',
        'transition-colors duration-(--duration-base) data-[state=checked]:border-accent data-[state=checked]:bg-accent',
        'focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-focus disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <Primitive.Thumb
        className={cn(
          'block size-3 rounded-full bg-primary transition-transform duration-(--duration-base)',
          'data-[state=checked]:translate-x-3 data-[state=checked]:bg-accent-fg',
        )}
      />
    </Primitive.Root>
  );
}
