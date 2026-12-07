import { describe, expect, it, vi } from 'vitest';

vi.mock('./documents', () => ({ createDocument: vi.fn(), getText: vi.fn(), onAnyContentChange: vi.fn() }));
vi.mock('./api', () => ({ openQueryTab: vi.fn() }));
vi.mock('@shared/ipc/renderer/client', () => ({ ipc: { invoke: vi.fn() } }));
vi.mock('@features/connections/renderer', () => ({ useConnectionsStore: { getState: vi.fn(), subscribe: vi.fn() } }));
vi.mock('@features/settings/renderer', () => ({ useSettingsStore: { getState: vi.fn(), subscribe: vi.fn() } }));

const { persistedSnapshot, restoreTabs } = await import('./persistence');
const { useTabsStore } = await import('./tabsStore');
const { ipc } = await import('@shared/ipc/renderer/client');
const { useConnectionsStore } = await import('@features/connections/renderer');
const { useSettingsStore } = await import('@features/settings/renderer');
const { workspaceGetTabs } = await import('@features/workspace/contracts');

const tabs = [
  { id: 'a', title: 'Query 1', dirty: true, profileId: 'p', database: 'db' },
  { id: 'b', title: 'report.sql', dirty: false, filePath: '/x/report.sql' },
  { id: 'c', title: 'notes.sql', dirty: true, filePath: '/x/notes.sql', customTitle: true },
];
const textOf = (id: string) => `SELECT '${id}'`;

describe('persistedSnapshot', () => {
  it('never includes SQL text unless restoreUnsavedText is on', () => {
    const snap = persistedSnapshot(tabs, 'b', { keepText: false, wordWrap: false, textOf });
    expect(snap.tabs.some((t) => 'text' in t)).toBe(false);
    expect(snap).toMatchObject({
      activeTabId: 'b',
      tabs: [
        { id: 'a', profileId: 'p', database: 'db', dirty: true },
        { id: 'b', filePath: '/x/report.sql' },
        { id: 'c', customTitle: true },
      ],
    });
  });

  it('with the opt-in, keeps text only for untitled or dirty tabs', () => {
    const snap = persistedSnapshot(tabs, 'a', { keepText: true, wordWrap: true, textOf });
    expect(snap.tabs.map((t) => t.text)).toEqual(["SELECT 'a'", undefined, "SELECT 'c'"]);
    expect(snap.wordWrap).toBe(true);
  });
});

describe('restoreTabs', () => {
  it('restores saved tabs once when startup runs twice (React StrictMode re-runs effects in dev)', async () => {
    vi.stubGlobal('window', { addEventListener: vi.fn() });
    const saved = {
      tabs: [
        { id: 'a', title: 'Query 1', dirty: false },
        { id: 'b', title: 'Query 2', dirty: false },
      ],
      activeTabId: 'b',
      wordWrap: false,
    };
    vi.mocked(ipc.invoke).mockImplementation((async (contract: unknown) =>
      contract === workspaceGetTabs ? saved : undefined) as never);
    vi.mocked(useConnectionsStore.getState).mockReturnValue({ loaded: true, profiles: [] } as never);
    vi.mocked(useSettingsStore.getState).mockReturnValue({
      loaded: true,
      settings: { restoreUnsavedText: false },
    } as never);

    await Promise.all([restoreTabs(), restoreTabs()]);

    const { tabs, activeTabId } = useTabsStore.getState();
    expect(tabs.map((t) => t.id)).toEqual(['a', 'b']);
    expect(activeTabId).toBe('b');
  });
});
