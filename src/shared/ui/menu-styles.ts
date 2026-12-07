/** Shared class names for dropdown + context menus so both look identical. */
export const menuContentClass =
  'z-50 min-w-44 overflow-hidden rounded-menu border border-default bg-raised p-1 text-sm text-primary shadow-menu';

export const menuItemClass =
  'relative flex h-6 cursor-default select-none items-center gap-2 rounded-control px-2 outline-none ' +
  'data-[highlighted]:bg-selected-strong data-[disabled]:text-disabled ' +
  // Shortcuts and notes are dimmer text; the stronger highlight needs them at full contrast.
  'data-[highlighted]:[&_.text-tertiary]:text-primary data-[highlighted]:[&_kbd]:text-primary ' +
  '[&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-secondary';

export const menuSeparatorClass = '-mx-1 my-1 h-px bg-subtle';

export const menuLabelClass = 'px-2 pt-1.5 pb-1 text-xs font-medium text-tertiary';
