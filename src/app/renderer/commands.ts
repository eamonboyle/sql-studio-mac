/**
 * Tiny renderer command registry. Native menu items arrive as 'menu:command' events; toolbar
 * buttons and Monaco keybindings call runCommand directly. Features register handlers from
 * their renderer code (usually in a useEffect) and must unregister on unmount.
 *
 *   useEffect(() => registerCommand('query.execute', () => run()), [run]);
 */
import { menuCommand, type AppCommandId } from '@app/contracts';
import { ipc } from '@shared/ipc/renderer/client';

export type CommandHandler = () => void | Promise<void>;
export type CommandSource = 'menu' | 'ui' | 'editor' | 'keyboard';

interface Entry {
  handler: CommandHandler;
  when?: () => boolean;
}

const handlers = new Map<AppCommandId, Entry[]>();
const lastRun = new Map<AppCommandId, { at: number; source: CommandSource; echoed: boolean }>();

/**
 * A native menu accelerator and an in-page handler (Monaco keybinding, pane keys) can both fire for ONE
 * key press. The second of such a menu/page pair within this window is dropped, once per press.
 * Presses from two in-page sources are always distinct key events (F6 in the editor, then F6 in the grid).
 */
export const DUPLICATE_WINDOW_MS = 100;

/**
 * Registers a handler for a command. Several surfaces may share one id (e.g. 'edit.find'): a handler
 * with `when` wins while its predicate is true (focus inside that surface); otherwise the most recent
 * handler without `when` runs. Returns an unregister function.
 */
export function registerCommand(id: AppCommandId, handler: CommandHandler, when?: () => boolean): () => void {
  const entry: Entry = { handler, when };
  const existing = handlers.get(id) ?? [];
  handlers.set(id, [...(when ? existing : existing.filter((e) => e.when)), entry]);
  return () => {
    const rest = (handlers.get(id) ?? []).filter((e) => e !== entry);
    if (rest.length) handlers.set(id, rest);
    else handlers.delete(id);
  };
}

export function hasCommand(id: AppCommandId): boolean {
  return handlers.has(id);
}

function resolveHandler(id: AppCommandId): CommandHandler | undefined {
  const list = handlers.get(id);
  if (!list) return undefined;
  for (let i = list.length - 1; i >= 0; i--) {
    const entry = list[i]!;
    if (entry.when?.()) return entry.handler;
  }
  return list.findLast((e) => !e.when)?.handler;
}

/** Runs a command. Returns false when nothing handled it or it was dropped as a duplicate. */
export function runCommand(id: AppCommandId, source: CommandSource = 'ui', now = Date.now()): boolean {
  const previous = lastRun.get(id);
  if (
    previous &&
    !previous.echoed &&
    previous.source !== source &&
    (previous.source === 'menu' || source === 'menu') &&
    now - previous.at < DUPLICATE_WINDOW_MS
  ) {
    previous.echoed = true;
    return false;
  }
  lastRun.set(id, { at: now, source, echoed: false });
  const handler = resolveHandler(id);
  if (!handler) return false;
  try {
    const result = handler();
    if (result instanceof Promise) result.catch((err: unknown) => console.error(`Command ${id} failed`, err));
  } catch (err) {
    console.error(`Command ${id} failed`, err);
  }
  return true;
}

/** Menu commands that still apply while a modal dialog is open: they don't act on what's behind it. */
const MODAL_SAFE_COMMANDS: ReadonlySet<AppCommandId> = new Set(['view.zoomIn', 'view.zoomOut', 'view.zoomReset']);

function openModal(): Element | null {
  return document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]');
}

/**
 * Subscribes to native menu commands. Call once at startup. Accelerators fire even while a modal
 * dialog has focus; commands are not applied to the hidden workspace behind it (Cmd+W in Settings
 * must not close a query tab).
 */
export function connectMenuCommands(): () => void {
  return ipc.on(menuCommand, ({ command }) => {
    if (openModal() && !MODAL_SAFE_COMMANDS.has(command)) return;
    runCommand(command, 'menu');
  });
}

/** Test helper. */
export function resetCommands(): void {
  handlers.clear();
  lastRun.clear();
}
