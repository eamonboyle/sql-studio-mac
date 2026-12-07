import type { ComponentProps, KeyboardEvent } from 'react';
import { ContextMenu as Primitive } from 'radix-ui';
import { cn } from './cn';
import { Kbd } from './kbd';
import { menuContentClass, menuItemClass, menuLabelClass, menuSeparatorClass } from './menu-styles';

export const ContextMenu = Primitive.Root;
/** Shift+F10 / the context-menu key: Chromium on macOS doesn't turn these into a contextmenu event. */
export function isContextMenuKey(e: Pick<KeyboardEvent, 'key' | 'shiftKey'>): boolean {
  return e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey);
}

/** Opens the trigger's menu for the focused element, anchored at its bottom-left. */
function openFromKeyboard(e: KeyboardEvent<HTMLElement>): void {
  if (e.defaultPrevented || !isContextMenuKey(e)) return;
  const target = e.target as HTMLElement;
  const rect = target.getBoundingClientRect();
  e.preventDefault();
  target.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: Math.round(rect.left + Math.min(24, rect.width / 2)),
      clientY: Math.round(rect.bottom),
    }),
  );
}

/** Context-menu trigger that also opens from the keyboard (Shift+F10 / context-menu key). */
export function ContextMenuTrigger({ onKeyDown, ...props }: ComponentProps<typeof Primitive.Trigger>) {
  return (
    <Primitive.Trigger
      {...props}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        openFromKeyboard(e);
      }}
    />
  );
}
export const ContextMenuGroup = Primitive.Group;

export function ContextMenuContent({ className, ...props }: ComponentProps<typeof Primitive.Content>) {
  return (
    <Primitive.Portal>
      <Primitive.Content className={cn(menuContentClass, className)} {...props} />
    </Primitive.Portal>
  );
}

export function ContextMenuItem({
  className,
  shortcut,
  children,
  ...props
}: ComponentProps<typeof Primitive.Item> & { shortcut?: string }) {
  return (
    <Primitive.Item className={cn(menuItemClass, className)} {...props}>
      {children}
      {shortcut ? <Kbd shortcut={shortcut} className="ml-auto pl-4" /> : null}
    </Primitive.Item>
  );
}

export function ContextMenuSeparator({ className, ...props }: ComponentProps<typeof Primitive.Separator>) {
  return <Primitive.Separator className={cn(menuSeparatorClass, className)} {...props} />;
}

export function ContextMenuLabel({ className, ...props }: ComponentProps<typeof Primitive.Label>) {
  return <Primitive.Label className={cn(menuLabelClass, className)} {...props} />;
}
