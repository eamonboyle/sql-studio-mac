import type { ComponentProps, ReactNode } from 'react';
import { Dialog as Primitive } from 'radix-ui';
import { X } from 'lucide-react';
import { cn } from './cn';

export const Dialog = Primitive.Root;
export const DialogTrigger = Primitive.Trigger;
export const DialogClose = Primitive.Close;

export interface DialogContentProps extends Omit<ComponentProps<typeof Primitive.Content>, 'title'> {
  title: ReactNode;
  /** Visually hidden unless provided as visible text; always announced. */
  description?: ReactNode;
  footer?: ReactNode;
  width?: number;
  /** Overrides for the scrollable body (default has padding); e.g. 'flex p-0' for split layouts. */
  bodyClassName?: string;
}

/** Compact modal: 6px radius, 13px title, hairline-separated header/footer. */
export function DialogContent({
  title,
  description,
  footer,
  width = 480,
  className,
  bodyClassName,
  children,
  ...props
}: DialogContentProps) {
  return (
    <Primitive.Portal>
      <Primitive.Overlay className="fixed inset-0 z-40 bg-overlay" />
      <Primitive.Content
        style={{ width }}
        className={cn(
          'fixed top-[14%] left-1/2 z-50 flex max-h-[76vh] -translate-x-1/2 flex-col',
          'rounded-menu border border-default bg-raised text-primary shadow-dialog outline-none',
          className,
        )}
        {...props}
      >
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-subtle pr-2 pl-4">
          <Primitive.Title className="text-md font-semibold">{title}</Primitive.Title>
          <Primitive.Close
            aria-label="Close"
            className="inline-flex size-6 items-center justify-center rounded-control text-secondary hover:bg-hover hover:text-primary"
          >
            <X size={14} strokeWidth={1.75} />
          </Primitive.Close>
        </div>
        {description ? (
          <Primitive.Description className="px-4 pt-3 text-sm text-secondary">{description}</Primitive.Description>
        ) : (
          <Primitive.Description className="sr-only">{title}</Primitive.Description>
        )}
        <div className={cn('min-h-0 flex-1 overflow-auto px-4 py-3', bodyClassName)}>{children}</div>
        {footer ? (
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-subtle px-4 py-2.5">
            {footer}
          </div>
        ) : null}
      </Primitive.Content>
    </Primitive.Portal>
  );
}
