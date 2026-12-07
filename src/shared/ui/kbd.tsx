import { cn } from './cn';

const MAC_SYMBOLS: Record<string, string> = {
  Cmd: '⌘',
  CmdOrCtrl: '⌘',
  Shift: '⇧',
  Alt: '⌥',
  Option: '⌥',
  Ctrl: '⌃',
  Enter: '↵',
  Backspace: '⌫',
};

/** Formats an accelerator like 'CmdOrCtrl+Shift+F' as '⇧⌘F' (macOS glyph order). */
export function formatShortcut(accelerator: string): string {
  const parts = accelerator.split('+');
  const order = ['Ctrl', 'Alt', 'Option', 'Shift', 'Cmd', 'CmdOrCtrl'];
  const mods = parts.filter((p) => order.includes(p)).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const keys = parts.filter((p) => !order.includes(p));
  return [...mods, ...keys].map((p) => MAC_SYMBOLS[p] ?? p.toUpperCase()).join('');
}

export function Kbd({ shortcut, className }: { shortcut: string; className?: string }) {
  return (
    <kbd className={cn('font-sans text-xs tracking-wide text-tertiary tabular-nums', className)}>
      {formatShortcut(shortcut)}
    </kbd>
  );
}
