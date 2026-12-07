import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DUPLICATE_WINDOW_MS, registerCommand, resetCommands, runCommand } from './commands';

beforeEach(() => resetCommands());

describe('command registry', () => {
  it('runs the registered handler and supports unregistering', () => {
    const fn = vi.fn();
    const off = registerCommand('view.toggleExplorer', fn);
    expect(runCommand('view.toggleExplorer', 'ui', 1000)).toBe(true);
    off();
    expect(runCommand('view.toggleExplorer', 'ui', 2000)).toBe(false);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('drops a menu double-fire of a command the editor just handled', () => {
    const fn = vi.fn();
    registerCommand('query.execute', fn);
    expect(runCommand('query.execute', 'editor', 1000)).toBe(true);
    expect(runCommand('query.execute', 'menu', 1000 + DUPLICATE_WINDOW_MS - 1)).toBe(false);
    expect(runCommand('query.execute', 'menu', 1000 + DUPLICATE_WINDOW_MS + 50)).toBe(true);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('allows rapid repeats from the same source', () => {
    const fn = vi.fn();
    registerCommand('query.execute', fn);
    runCommand('query.execute', 'editor', 1000);
    runCommand('query.execute', 'editor', 1010);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('runs quick presses that move between in-page surfaces (F6 out of the editor, then F6 again)', () => {
    const fn = vi.fn();
    registerCommand('view.focusNextPane', fn);
    expect(runCommand('view.focusNextPane', 'editor', 1000)).toBe(true);
    expect(runCommand('view.focusNextPane', 'keyboard', 1040)).toBe(true);
    expect(runCommand('view.focusNextPane', 'editor', 1080)).toBe(true);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('drops one menu echo per press, not the next press', () => {
    const fn = vi.fn();
    registerCommand('view.focusNextPane', fn);
    expect(runCommand('view.focusNextPane', 'menu', 1000)).toBe(true);
    expect(runCommand('view.focusNextPane', 'keyboard', 1002)).toBe(false);
    expect(runCommand('view.focusNextPane', 'editor', 1040)).toBe(true);
    expect(runCommand('view.focusNextPane', 'menu', 1042)).toBe(false);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('routes a shared command to the scoped handler while its focus predicate holds', () => {
    const editor = vi.fn();
    const grid = vi.fn();
    let gridFocused = false;
    registerCommand('edit.find', editor);
    const off = registerCommand('edit.find', grid, () => gridFocused);
    runCommand('edit.find', 'menu', 1000);
    gridFocused = true;
    runCommand('edit.find', 'menu', 2000);
    expect([editor.mock.calls.length, grid.mock.calls.length]).toEqual([1, 1]);
    off();
    gridFocused = false;
    runCommand('edit.find', 'menu', 3000);
    expect(editor).toHaveBeenCalledTimes(2);
  });
});
