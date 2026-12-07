import type { ComponentProps } from 'react';
import { Tabs as Primitive } from 'radix-ui';
import { cn } from './cn';

/** Underline-style panel tabs (e.g. Results | Messages). */
export const Tabs = Primitive.Root;

export function TabsList({ className, ...props }: ComponentProps<typeof Primitive.List>) {
  return <Primitive.List className={cn('flex h-full items-stretch gap-3', className)} {...props} />;
}

export function TabsTrigger({ className, ...props }: ComponentProps<typeof Primitive.Trigger>) {
  return (
    <Primitive.Trigger
      className={cn(
        'relative inline-flex items-center gap-1.5 px-0.5 text-sm text-secondary outline-none',
        'transition-colors duration-(--duration-fast) hover:text-primary',
        'data-[state=active]:text-primary',
        'after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-transparent',
        'data-[state=active]:after:bg-accent',
        'focus-visible:outline-1 focus-visible:outline-focus',
        className,
      )}
      {...props}
    />
  );
}

export function TabsContent({ className, ...props }: ComponentProps<typeof Primitive.Content>) {
  return <Primitive.Content className={cn('min-h-0 flex-1 outline-none', className)} {...props} />;
}
