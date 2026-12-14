// @vitest-environment jsdom
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CellValue, ColumnInfo } from '@features/query-execution/contracts';
import type { ResultSetState, TabExecution } from '@features/query-execution/renderer';

vi.mock('@features/query-editor/renderer', () => ({
  monaco: {},
  revealEditorLine: vi.fn(),
  useActiveTab: () => undefined,
}));

const { ResultsGrid } = await import('./grid/ResultsGrid');
const { ResultsView } = await import('./ResultsView');
const { revealEditorLine } = await import('@features/query-editor/renderer');
const { EMPTY_GRID_UI } = await import('./resultsStore');
const { TooltipProvider } = await import('@shared/ui');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const VIEWPORT = { width: 800, height: 300 };
let clipboard: string[] = [];

beforeAll(() => {
  // jsdom has no layout: give every element the grid viewport size so the virtualizers render.
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => VIEWPORT.width });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => VIEWPORT.height });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text: string) => void clipboard.push(text) },
  });
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never;
});

let root: Root | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  clipboard = [];
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
});

function render(el: ReactElement) {
  act(() => {
    root ??= createRoot(host);
    root.render(createElement(TooltipProvider, null, el));
  });
}

const col = (ordinal: number, name: string, sqlType: string): ColumnInfo => ({ ordinal, name, sqlType });

function resultSet(columns: ColumnInfo[], rows: CellValue[][], patch: Partial<ResultSetState> = {}): ResultSetState {
  return { resultIndex: 0, columns, rows, received: rows.length, done: true, truncated: false, version: 1, ...patch };
}

function grid(rs: ResultSetState, props: Record<string, unknown> = {}) {
  return createElement(ResultsGrid, {
    resultSet: rs,
    version: rs.version,
    density: 'compact',
    ui: EMPTY_GRID_UI,
    onUiChange: () => undefined,
    findQuery: '',
    ...props,
  });
}

const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel)!;
const qa = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const cell = (r: number, c: number) => q(`[data-cell][data-r="${r}"][data-c="${c}"]`);

function mouse(el: EventTarget, type: string, init: MouseEventInit = {}) {
  act(() => {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init }));
  });
}
function key(el: Element, k: string, init: KeyboardEventInit = {}) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }));
  });
}
async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe('ResultsGrid', () => {
  const columns = [col(0, 'id', 'int'), col(1, 'id', 'int'), col(2, '', 'nvarchar'), col(3, 'note', 'nvarchar')];
  const rows: CellValue[][] = [
    [1, 2, null, 'NULL'],
    [3, 4, 'a\tb', 'line1\nline2'],
    [5, 6, 'say "hi"', '日本語 🙂'],
  ];

  it('renders duplicate and empty column names, distinct NULL, and right-aligned numbers', () => {
    render(grid(resultSet(columns, rows)));
    const headers = qa('[role="columnheader"]').map((h) => h.textContent);
    expect(headers).toEqual(['id', 'id', '(No column name)', 'note']);
    const nullCell = cell(0, 2);
    expect(nullCell.querySelector('.italic')?.textContent).toBe('NULL');
    expect(cell(0, 3).querySelector('.italic')).toBeNull();
    expect(cell(0, 3).textContent).toBe('NULL');
    expect(cell(0, 0).className).toContain('text-right');
    expect(cell(1, 3).textContent).toBe('line1↵line2');
  });

  it('virtualises rows: 100k rows render only a viewport worth of DOM rows', () => {
    const big = Array.from({ length: 100_000 }, (_, i) => [i, i * 2, `r${i}`, null] as CellValue[]);
    render(grid(resultSet(columns, big)));
    const rendered = qa('[role="row"]').length;
    expect(rendered).toBeGreaterThan(5);
    expect(rendered).toBeLessThan(60);
    expect(q('[data-testid="results-grid"]').dataset.rows).toBe('100000');
  });

  it('selects a rectangle with click + shift+click and copies Excel-compatible TSV', async () => {
    render(grid(resultSet(columns, rows)));
    mouse(cell(0, 2), 'mousedown');
    mouse(window, 'mouseup');
    mouse(cell(2, 3), 'mousedown', { shiftKey: true });
    mouse(window, 'mouseup');
    expect(qa('[aria-selected="true"]')).toHaveLength(6);
    key(q('[data-testid="results-grid"]'), 'c', { metaKey: true });
    await flush();
    expect(clipboard.at(-1)).toBe('NULL\tNULL\n"a\tb"\t"line1\nline2"\n"say ""hi"""\t日本語 🙂');
    key(q('[data-testid="results-grid"]'), 'c', { metaKey: true, shiftKey: true });
    await flush();
    expect(clipboard.at(-1)?.split('\n')[0]).toBe('\tnote');
  });

  it('moves the active cell with the keyboard and selects all with Cmd+A', async () => {
    render(grid(resultSet(columns, rows)));
    const el = q('[data-testid="results-grid"]');
    mouse(cell(0, 0), 'mousedown');
    mouse(window, 'mouseup');
    key(el, 'ArrowDown');
    key(el, 'ArrowRight', { shiftKey: true });
    expect(qa('[aria-selected="true"]').map((c) => `${c.dataset.r},${c.dataset.c}`)).toEqual(['1,0', '1,1']);
    expect(cell(1, 0).className).toContain('grid-active-cell');
    key(el, 'a', { metaKey: true });
    expect(qa('[aria-selected="true"]')).toHaveLength(12);
    mouse(q('[data-gutter="1"]'), 'mousedown');
    mouse(window, 'mouseup');
    key(el, 'c', { metaKey: true });
    await flush();
    expect(clipboard.at(-1)).toBe('3\t4\t"a\tb"\t"line1\nline2"');
  });

  it('leaves gaps in a sparse copy but only counts the selected cells', async () => {
    const onNotify = vi.fn();
    render(grid(resultSet(columns, rows), { onNotify }));
    mouse(cell(0, 0), 'mousedown');
    mouse(window, 'mouseup');
    mouse(cell(1, 1), 'mousedown', { metaKey: true });
    mouse(window, 'mouseup');
    key(q('[data-testid="results-grid"]'), 'c', { metaKey: true });
    await flush();
    expect(clipboard.at(-1)).toBe('1\t\n\t4');
    expect(onNotify).toHaveBeenLastCalledWith('Copied 2 cells');
  });

  it('sorts loaded rows locally from the header without touching the data, keeping row numbers', () => {
    const data: CellValue[][] = [['10.5'], [null], ['9.25'], ['-1']];
    let ui = EMPTY_GRID_UI;
    const rs = resultSet([col(0, 'amount', 'decimal')], data);
    const onUiChange = (patch: Partial<typeof ui>) => {
      ui = { ...ui, ...patch };
      render(grid(rs, { ui, onUiChange }));
    };
    render(grid(rs, { ui, onUiChange }));
    act(() => q<HTMLButtonElement>('[data-sort]').click());
    const values = () => qa('[data-cell]').map((c) => c.textContent);
    const gutters = () => qa('[data-gutter]').map((g) => g.textContent);
    expect(values()).toEqual(['NULL', '-1', '9.25', '10.5']);
    expect(gutters()).toEqual(['2', '4', '3', '1']);
    act(() => q<HTMLButtonElement>('[data-sort]').click());
    expect(values()).toEqual(['10.5', '9.25', '-1', 'NULL']);
    act(() => q<HTMLButtonElement>('[data-sort]').click());
    expect(values()).toEqual(['10.5', 'NULL', '9.25', '-1']);
    expect(data[0]).toEqual(['10.5']);
  });

  it('re-renders appended rows from the same array via version', () => {
    const data: CellValue[][] = [[1, 1, 'a', 'x']];
    const rs = resultSet(columns, data, { done: false });
    render(grid(rs));
    expect(qa('[role="row"]').length - 1).toBe(1);
    const firstRow = qa('[role="row"]')[1];
    data.push([2, 2, 'b', 'y'], [3, 3, 'c', 'z']);
    render(grid({ ...rs, version: 2 }));
    expect(qa('[role="row"]').length - 1).toBe(3);
    expect(qa('[role="row"]')[1]).toBe(firstRow);
  });

  it('keeps the selected row selected when a sort made while streaming is redone on completion', async () => {
    const data: CellValue[][] = [[30], [10], [20]];
    const sorted = { columnSizing: {}, sort: { col: 0, dir: 'asc' as const } };
    const rs = resultSet([col(0, 'n', 'int')], data, { done: false });
    render(grid(rs, { ui: sorted }));
    expect(qa('[data-cell]').map((c) => c.textContent)).toEqual(['10', '20', '30']);
    mouse(cell(1, 0), 'mousedown'); // 20
    mouse(window, 'mouseup');
    // The rest of the result arrives; on completion the local sort covers every row.
    data.push([5], [15]);
    render(grid({ ...rs, done: true, version: 2 }, { ui: sorted }));
    expect(qa('[data-cell]').map((c) => c.textContent)).toEqual(['5', '10', '15', '20', '30']);
    key(q('[data-testid="results-grid"]'), 'c', { metaKey: true });
    await flush();
    expect(clipboard.at(-1)).toBe('20');
  });

  it('extends Find during streaming without moving the current match or user selection', async () => {
    const data: CellValue[][] = Array.from({ length: 5000 }, (_, i) => [i === 0 || i === 4000 ? 'hit' : 'x', i]);
    const cols2 = [col(0, 'a', 'nvarchar'), col(1, 'b', 'int')];
    const rs = resultSet(cols2, data, { done: false });
    const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
    const onFindStatus = vi.fn();
    render(grid(rs, { findQuery: 'hit', onFindStatus }));
    await wait(250);
    expect(qa('[aria-selected="true"]').map((c) => `${c.dataset.r},${c.dataset.c}`)).toEqual(['0,0']);
    mouse(cell(2, 1), 'mousedown');
    mouse(window, 'mouseup');
    for (let i = 5000; i < 10_000; i++) data.push([i === 6000 ? 'hit' : 'x', i]);
    render(grid({ ...rs, version: 2 }, { findQuery: 'hit', onFindStatus }));
    await flush();
    expect(onFindStatus).toHaveBeenLastCalledWith(expect.objectContaining({ count: 3, current: 0, searching: false }));
    expect(qa('[aria-selected="true"]').map((c) => `${c.dataset.r},${c.dataset.c}`)).toEqual(['2,1']);
    data.push(['hit', 10_000]);
    render(grid({ ...rs, done: true, version: 3 }, { findQuery: 'hit', onFindStatus }));
    await flush();
    expect(onFindStatus).toHaveBeenLastCalledWith(expect.objectContaining({ count: 4, current: 0, searching: false }));
    render(grid({ ...rs, done: true, version: 3 }, { findQuery: '10000', onFindStatus }));
    await wait(250);
    expect(onFindStatus).toHaveBeenLastCalledWith(expect.objectContaining({ count: 1, current: 0 }));
  });

  it('finds within loaded rows and reports "n of m"', async () => {
    const statuses: { count: number; current: number }[] = [];
    render(grid(resultSet(columns, rows), { findQuery: 'LINE', onFindStatus: (s: never) => statuses.push(s) }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(statuses.at(-1)).toMatchObject({ count: 1, current: 0 });
    expect(cell(1, 3).className).toContain('bg-warning');
  });
});

describe('ResultsView', () => {
  const exec = (patch: Partial<TabExecution>): TabExecution => ({
    executionId: 'e1',
    status: 'completed',
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 1200,
    resultSets: [],
    messages: [],
    previewLimit: 10_000,
    ...patch,
  });
  const view = (execution: TabExecution | undefined) =>
    createElement(ResultsView, { tabId: 't1', execution, maximized: false, onToggleMaximize: () => undefined });
  const tabs = () => qa('[role="tab"]').map((t) => t.textContent);

  it('shows the never-run empty state', () => {
    render(view(undefined));
    expect(host.textContent).toContain('Run a query to see its results here.');
  });

  it('labels multiple result sets, counts errors and shows a precise truncation banner', () => {
    const cols = [col(0, 'n', 'int')];
    render(
      view(
        exec({
          executionId: 'e2',
          previewLimit: 5,
          resultSets: [
            resultSet(cols, [[1], [2]]),
            {
              ...resultSet(
                cols,
                Array.from({ length: 5 }, () => [1]),
              ),
              resultIndex: 1,
              received: 100_000,
              truncated: true,
            },
          ],
          messages: [{ kind: 'error', text: 'bad', number: 50000, severity: 16, state: 1, at: '' }],
        }),
      ),
    );
    expect(tabs()).toEqual(['Results 1 (2 rows)', 'Results 2 (5 rows)', 'Messages1']);
    act(() => {
      qa('[role="tab"]')[1]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    });
    expect(q('[data-testid="truncation-banner"]').textContent).toContain(
      'Showing the first 5 of 100,000 rows received. Raise the preview limit in Settings to load more.',
    );
  });

  it('auto-selects Messages when no result set was returned, and clicking an error reveals its line', () => {
    render(
      view(
        exec({
          executionId: 'e3',
          status: 'failed',
          messages: [
            {
              kind: 'error',
              text: "Invalid object name 'x'.",
              number: 208,
              severity: 16,
              state: 1,
              line: 2,
              editorLine: 9,
              at: '',
            },
          ],
        }),
      ),
    );
    expect(q('[role="tab"][aria-selected="true"]').textContent).toBe('Messages1');
    const line = q('[data-testid="message-line"][data-kind="error"]');
    expect(line.textContent).toContain("Msg 208, Level 16, State 1, Line 2\nInvalid object name 'x'.");
    act(() => (line as HTMLButtonElement).click());
    expect(revealEditorLine).toHaveBeenCalledWith('t1', 9, undefined);
  });

  it('keeps the find bar with its query tab: another tab does not inherit it', () => {
    const cols = [col(0, 'n', 'nvarchar')];
    const at = (tabId: string, executionId: string) =>
      createElement(ResultsView, {
        tabId,
        execution: exec({ executionId, resultSets: [resultSet(cols, [['Name 1'], ['x']])] }),
        maximized: false,
        onToggleMaximize: () => undefined,
      });
    render(at('t1', 'e5'));
    act(() => q<HTMLButtonElement>('button[aria-label="Find in loaded rows"]').click());
    expect(qa('[data-testid="results-find"]')).toHaveLength(1);
    render(at('t2', 'e6'));
    expect(qa('[data-testid="results-find"]')).toHaveLength(0);
    render(at('t1', 'e5'));
    expect(qa('[data-testid="results-find"]')).toHaveLength(1);
  });

  it('groups keystrokes but searches pasted and multi-character input on the next turn', async () => {
    vi.useFakeTimers();
    try {
      render(view(exec({ resultSets: [resultSet([col(0, 'name', 'nvarchar')], [['alpha'], ['alpine'], ['beta']])] })));
      act(() => q<HTMLButtonElement>('button[aria-label="Find in loaded rows"]').click());
      const input = q<HTMLInputElement>('[data-testid="results-find"] input');
      const count = () => q('[data-testid="results-find-count"]').textContent;
      const edit = (value: string, inputType = 'insertText') =>
        act(() => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
          input.dispatchEvent(new InputEvent('input', { inputType, bubbles: true }));
        });
      const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
      edit('a');
      await advance(80);
      edit('al');
      await advance(80);
      expect(count()).toBe('Searching…');
      await advance(20);
      expect(count()).toBe('1 of 2');
      edit('alpha');
      await advance(0);
      expect(count()).toBe('1 of 1');
      edit('alphax');
      edit('beta', 'insertFromPaste');
      await advance(0);
      expect(count()).toBe('1 of 1');
      expect(cell(2, 0).className).toContain('bg-warning');
      await advance(120);
      expect(count()).toBe('1 of 1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('says when a query completed without result sets', () => {
    render(view(exec({ executionId: 'e4', rowsAffected: 3 })));
    act(() => {
      qa('[role="tab"]')[0]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    });
    expect(host.textContent).toContain('Query completed. No result sets were returned.');
    expect(host.textContent).toContain('3 rows affected.');
  });
});
