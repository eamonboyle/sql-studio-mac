/**
 * Owned UI primitives (shadcn approach: copied + restyled to SQL Studio tokens).
 * Renderer-only. Must not import electron, node or any main-process (`/main/`) module.
 */
export { cn } from './cn';
export { Button, buttonVariants, type ButtonProps } from './button';
export { Kbd, formatShortcut } from './kbd';
export { Tooltip, TooltipProvider } from './tooltip';
export * from './dropdown-menu';
export * from './context-menu';
export * from './dialog';
export * from './tabs';
export { Input, inputClass } from './input';
export * from './select';
export { Checkbox } from './checkbox';
export { Switch } from './switch';
export { SegmentedControl, type SegmentedOption } from './segmented-control';
export { EmptyState } from './empty-state';
