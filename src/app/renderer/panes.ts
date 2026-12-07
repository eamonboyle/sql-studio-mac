/**
 * Keyboard pane focus: View ▸ Focus explorer/editor/results (Cmd+1/2/3) and F6 / Shift+F6 cycling.
 * Panes are the Workspace regions marked with `data-pane`; each pane picks its own focus target
 * (roving-tabindex row, Monaco, results grid) so focus lands where arrow keys already work.
 */
import type { AppCommandId } from '@app/contracts';
import { focusEditor } from '@features/query-editor/renderer';
import { useLayoutStore } from '@features/workspace/renderer';
import { runCommand } from './commands';

export const PANE_ORDER = ['explorer', 'editor', 'inspector', 'results'] as const;
export type Pane = (typeof PANE_ORDER)[number];

function paneElement(pane: Pane): HTMLElement | null {
  const el = document.querySelector<HTMLElement>(`[data-pane="${pane}"]`);
  return el && el.getClientRects().length > 0 ? el : null;
}

function visible(el: HTMLElement): boolean {
  return el.getClientRects().length > 0 && !el.closest('[hidden]');
}

function first(root: HTMLElement, selectors: readonly string[]): HTMLElement | null {
  for (const selector of selectors) {
    for (const el of root.querySelectorAll<HTMLElement>(selector)) if (visible(el)) return el;
  }
  return null;
}

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), [tabindex="0"]';

const TARGETS: Record<Exclude<Pane, 'editor'>, readonly string[]> = {
  explorer: [
    '[role="treeitem"][aria-selected="true"][tabindex="0"]',
    '[role="treeitem"][tabindex="0"]',
    '[data-pane-focus]',
    FOCUSABLE,
  ],
  inspector: ['[role="tab"][aria-selected="true"]', FOCUSABLE],
  results: [
    '[data-testid="results-grid"]',
    '[data-testid="messages-scroll"]',
    '[role="tab"][aria-selected="true"]',
    FOCUSABLE,
  ],
};

export function currentPane(): Pane | null {
  const el = document.activeElement?.closest<HTMLElement>('[data-pane]');
  const pane = el?.dataset.pane;
  return (PANE_ORDER as readonly string[]).includes(pane ?? '') ? (pane as Pane) : null;
}

function focusNow(pane: Pane): boolean {
  const root = paneElement(pane);
  if (!root) return false;
  if (pane === 'editor') {
    const empty = root.querySelector<HTMLElement>('[data-testid="editor-empty"] button');
    if (empty) {
      empty.focus();
      return true;
    }
    focusEditor();
    return true;
  }
  const target = first(root, TARGETS[pane]);
  target?.focus();
  return Boolean(target);
}

const modalOpen = () => document.querySelector('[role="dialog"], [role="alertdialog"]') !== null;

/** Focuses a pane; the explorer is shown first when it is collapsed. Never moves focus out of a dialog. */
export function focusPane(pane: Pane): boolean {
  if (modalOpen()) return false;
  if (pane === 'explorer' && useLayoutStore.getState().explorerCollapsed) {
    useLayoutStore.getState().toggleExplorer();
    requestAnimationFrame(() => requestAnimationFrame(() => focusNow('explorer')));
    return true;
  }
  return focusNow(pane);
}

/** Next/previous visible pane after the one holding focus; from outside every pane, the first/last. */
export function cyclePane(delta: 1 | -1): void {
  if (modalOpen()) return;
  const panes = PANE_ORDER.filter((p) => paneElement(p));
  if (panes.length === 0) return;
  const current = currentPane();
  const start = current ? panes.indexOf(current) : delta === 1 ? -1 : panes.length;
  for (let step = 1; step <= panes.length; step++) {
    const next = panes[(((start + delta * step) % panes.length) + panes.length) % panes.length]!;
    if (focusNow(next)) return;
  }
}

const PANE_KEYS: Record<string, AppCommandId> = {
  F6: 'view.focusNextPane',
  'Shift+F6': 'view.focusPreviousPane',
  'Mod+1': 'view.focusExplorer',
  'Mod+2': 'view.focusEditor',
  'Mod+3': 'view.focusResults',
};

/**
 * Pane keys handled in the page as well as by the native menu, so they also work where the menu
 * doesn't see the key (e.g. synthetic input in tests). The command registry drops the double-fire.
 */
export function listenPaneKeys(): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.altKey) return;
    const mod = navigator.platform.startsWith('Mac') ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    const name = e.key === 'F6' ? (e.shiftKey ? 'Shift+F6' : 'F6') : mod && !e.shiftKey ? `Mod+${e.key}` : '';
    const command = PANE_KEYS[name];
    if (!command || (e.key === 'F6' && (e.metaKey || e.ctrlKey))) return;
    e.preventDefault();
    runCommand(command, 'keyboard');
  };
  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}
