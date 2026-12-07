import type { ComponentProps } from 'react';
import { Select as Primitive } from 'radix-ui';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from './cn';
import { menuContentClass, menuItemClass } from './menu-styles';

export const Select = Primitive.Root;
export const SelectGroup = Primitive.Group;
export const SelectValue = Primitive.Value;

export function SelectTrigger({ className, children, ...props }: ComponentProps<typeof Primitive.Trigger>) {
  return (
    <Primitive.Trigger
      className={cn(
        'inline-flex h-6 min-w-0 items-center justify-between gap-1.5 rounded-control border border-default bg-input pr-1.5 pl-2',
        'text-sm text-primary outline-none hover:border-strong focus-visible:border-accent',
        'data-[placeholder]:text-tertiary disabled:text-disabled',
        className,
      )}
      {...props}
    >
      <span className="truncate">{children}</span>
      <Primitive.Icon>
        <ChevronDown size={14} strokeWidth={1.75} className="text-secondary" />
      </Primitive.Icon>
    </Primitive.Trigger>
  );
}

export function SelectContent({
  className,
  children,
  position = 'popper',
  ...props
}: ComponentProps<typeof Primitive.Content>) {
  return (
    <Primitive.Portal>
      <Primitive.Content
        position={position}
        sideOffset={4}
        className={cn(menuContentClass, 'max-h-72 min-w-(--radix-select-trigger-width)', className)}
        {...props}
      >
        <Primitive.Viewport>{children}</Primitive.Viewport>
      </Primitive.Content>
    </Primitive.Portal>
  );
}

export function SelectItem({ className, children, ...props }: ComponentProps<typeof Primitive.Item>) {
  return (
    <Primitive.Item className={cn(menuItemClass, 'pr-6', className)} {...props}>
      <Primitive.ItemText>{children}</Primitive.ItemText>
      <Primitive.ItemIndicator className="absolute right-1.5 inline-flex">
        <Check strokeWidth={1.75} />
      </Primitive.ItemIndicator>
    </Primitive.Item>
  );
}
