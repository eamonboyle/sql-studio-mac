import { describe, expect, it } from 'vitest';
import { summarizeQuit } from './quitSummary';

const tabs = [
  { id: 'a', title: 'Query 1', dirty: true },
  { id: 'b', title: 'orders.sql', dirty: false },
  { id: 'c', title: 'Query 2', dirty: true },
];

describe('summarizeQuit', () => {
  it('lists dirty tabs and tabs with open transactions', () => {
    expect(summarizeQuit(tabs, { b: 2, c: 0 }, false)).toEqual({
      dirtyTabs: ['Query 1', 'Query 2'],
      transactionTabs: ['orders.sql'],
    });
  });

  it('ignores dirty text when it is persisted for restore, but never open transactions', () => {
    expect(summarizeQuit(tabs, { a: 1 }, true)).toEqual({ dirtyTabs: [], transactionTabs: ['Query 1'] });
  });

  it('warns for a tab whose transaction count is unknown (null), not for one without a session', () => {
    expect(summarizeQuit(tabs, { a: null, b: undefined }, true)).toEqual({
      dirtyTabs: [],
      transactionTabs: ['Query 1'],
    });
  });

  it('reports nothing for clean tabs', () => {
    expect(summarizeQuit([{ id: 'x', title: 'x', dirty: false }], {}, false)).toEqual({
      dirtyTabs: [],
      transactionTabs: [],
    });
  });
});
