import { describe, expect, it } from 'vitest';
import {
  addTab,
  duplicateTab,
  moveTab,
  neighbourTab,
  nextUntitledTitle,
  removeTab,
  renameTab,
  setActive,
  setTabContext,
  tabsToClose,
  type TabsSnapshot,
} from './tabsModel';

const empty: TabsSnapshot = { tabs: [], activeTabId: '' };
const three = (): TabsSnapshot => {
  let s = addTab(empty, { id: 'a', profileId: 'p1', database: 'db1' });
  s = addTab(s, { id: 'b', profileId: 'p2' });
  s = addTab(s, { id: 'c' });
  return s;
};
const ids = (s: TabsSnapshot) => s.tabs.map((t) => t.id);

describe('tab reducers', () => {
  it('creates untitled tabs after the active one with the next free number', () => {
    let s = three();
    expect(s.tabs.map((t) => t.title)).toEqual(['Query 1', 'Query 2', 'Query 3']);
    s = setActive(s, 'a');
    s = addTab(s, { id: 'd' });
    expect(ids(s)).toEqual(['a', 'd', 'b', 'c']);
    expect(s.activeTabId).toBe('d');
    expect(nextUntitledTitle(s.tabs)).toBe('Query 5');
    expect(addTab(empty, { id: 'f', filePath: '/x/report.sql' }).tabs[0]?.title).toBe('report.sql');
  });

  it('never adds a second tab with an existing id (ids key the strip and the editor models)', () => {
    const s = addTab(three(), { id: 'a', title: 'Again' });
    expect(ids(s)).toEqual(['a', 'b', 'c']);
    expect(s.tabs[0]?.title).toBe('Query 1');
  });

  it('closing the active tab activates its right neighbour, else the left one', () => {
    let s = setActive(three(), 'b');
    s = removeTab(s, 'b');
    expect([ids(s), s.activeTabId]).toEqual([['a', 'c'], 'c']);
    s = removeTab(s, 'c');
    expect(s.activeTabId).toBe('a');
    s = removeTab(s, 'a');
    expect(s).toEqual({ tabs: [], activeTabId: '' });
  });

  it('closing an inactive tab keeps the active one', () => {
    const s = removeTab(setActive(three(), 'c'), 'a');
    expect(s.activeTabId).toBe('c');
  });

  it('reorders by target index', () => {
    expect(ids(moveTab(three(), 'a', 2))).toEqual(['b', 'c', 'a']);
    expect(ids(moveTab(three(), 'c', 0))).toEqual(['c', 'a', 'b']);
    const s = three();
    expect(moveTab(s, 'b', 1)).toBe(s);
  });

  it('renames (trimmed, non-empty) and marks the title custom', () => {
    const s = renameTab(three(), 'a', '  Orders report ');
    expect(s.tabs[0]).toMatchObject({ title: 'Orders report', customTitle: true });
    expect(renameTab(s, 'a', '   ')).toBe(s);
  });

  it('duplicates context but never the file path or dirty state', () => {
    let s = addTab(empty, { id: 'a', filePath: '/q/report.sql', profileId: 'p1', database: 'db', dirty: true });
    s = duplicateTab(s, 'a', 'copy');
    expect(s.activeTabId).toBe('copy');
    expect(s.tabs[1]).toEqual({
      id: 'copy',
      title: 'report copy',
      customTitle: true,
      dirty: false,
      profileId: 'p1',
      database: 'db',
    });
  });

  it('changing one tab context never touches another tab', () => {
    const before = three();
    const after = setTabContext(setActive(before, 'a'), 'b', { profileId: 'p9', database: 'x' });
    expect(after.tabs[0]).toBe(before.tabs[0]);
    expect(after.tabs[2]).toBe(before.tabs[2]);
    expect(after.tabs[1]).toMatchObject({ profileId: 'p9', database: 'x' });
    // Switching tabs keeps every context as it was.
    expect(setActive(after, 'c').tabs).toBe(after.tabs);
  });

  it('clears denormalised profile fields when the profile changes', () => {
    let s = addTab(empty, { id: 'a', profileId: 'p1' });
    s = { ...s, tabs: [{ ...s.tabs[0]!, connectionName: 'Prod', environment: 'production' }] };
    expect(setTabContext(s, 'a', { profileId: 'p1', database: 'db' }).tabs[0]).toMatchObject({
      connectionName: 'Prod',
    });
    expect(setTabContext(s, 'a', { profileId: 'p2' }).tabs[0]).toEqual({
      id: 'a',
      title: 'Query 1',
      dirty: false,
      profileId: 'p2',
    });
  });

  it('lists tabs for close others / close to the right and cycles neighbours', () => {
    const s = three();
    expect(tabsToClose(s, 'b', 'others')).toEqual(['a', 'c']);
    expect(tabsToClose(s, 'b', 'right')).toEqual(['c']);
    expect(neighbourTab(s, 1)).toBe('a');
    expect(neighbourTab(setActive(s, 'a'), -1)).toBe('c');
  });
});
