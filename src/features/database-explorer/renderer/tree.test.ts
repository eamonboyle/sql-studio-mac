import { describe, expect, it } from 'vitest';
import { Virtualizer } from '@tanstack/react-virtual';
import type { DatabaseInfo, ExplorerObject } from '../contracts';
import {
  buildRows,
  loadKey,
  loadKeyInScope,
  nodeId,
  parentIndex,
  scopeKey,
  type LoadState,
  type TreeData,
} from './tree';

const P = 'profile-1';
const db = (name: string, extra: Partial<DatabaseInfo> = {}): DatabaseInfo => ({
  name,
  databaseId: 5,
  state: 'ONLINE',
  accessible: true,
  isSystem: false,
  isSnapshot: false,
  isReadOnly: false,
  userAccess: 'MULTI_USER',
  ...extra,
});
const table = (i: number): ExplorerObject => ({
  schema: 'dbo',
  name: `T${String(i).padStart(5, '0')}`,
  objectId: 1000 + i,
  type: 'U',
});

function data(
  loads: Record<string, LoadState>,
  expanded: Record<string, boolean> = {},
  filters: Record<string, string> = {},
): TreeData {
  return { loads, expanded, filters };
}

describe('buildRows', () => {
  it('starts with Databases expanded and requests the database list', () => {
    const { rows, missing } = buildRows(P, data({}));
    expect(rows.map((r) => [r.label, r.depth])).toEqual([
      ['Databases', 0],
      ['Loading…', 1],
    ]);
    expect(missing).toEqual([{ type: 'databases', profileId: P }]);
  });

  it('groups system databases, locks inaccessible ones and shows folder counts after load', () => {
    const dbs = [
      db('master', { isSystem: true }),
      db('app'),
      db('locked', { accessible: false }),
      db('gone', { state: 'OFFLINE', accessible: false }),
    ];
    const loads: Record<string, LoadState> = {
      [loadKey({ type: 'databases', profileId: P })]: { status: 'loaded', data: dbs },
      [loadKey({ type: 'objects', profileId: P, database: 'app', kind: 'tables' })]: {
        status: 'loaded',
        data: [table(1), table(2)],
      },
    };
    const { rows, missing } = buildRows(
      P,
      data(loads, { [nodeId.database(P, 'app')]: true, [nodeId.database(P, 'locked')]: true }),
    );
    expect(rows.map((r) => `${'  '.repeat(r.depth)}${r.label}${r.count !== undefined ? ` ${r.count}` : ''}`)).toEqual([
      'Databases 4',
      '  System databases 1',
      '  app',
      '    Tables 2',
      '    Views',
      '    Stored procedures',
      '    Functions',
      '    Synonyms',
      '  locked',
      '  gone',
    ]);
    expect(rows.find((r) => r.label === 'locked')).toMatchObject({
      expandable: false,
      expanded: false,
      locked: "You don't have access to locked.",
    });
    expect(rows.find((r) => r.label === 'gone')?.locked).toBe("gone is offline, so it can't be browsed.");
    expect(missing).toEqual([]);
  });

  it('puts snapshots in a collapsed Database snapshots folder, out of the database list and count', () => {
    const dbs = [
      db('master', { isSystem: true }),
      db('app'),
      db('app_snapshot', { isSnapshot: true, sourceDatabase: 'app', isReadOnly: true }),
    ];
    const loads: Record<string, LoadState> = {
      [loadKey({ type: 'databases', profileId: P })]: { status: 'loaded', data: dbs },
    };
    const collapsed = buildRows(P, data(loads)).rows;
    expect(
      collapsed.map((r) => `${'  '.repeat(r.depth)}${r.label}${r.count !== undefined ? ` ${r.count}` : ''}`),
    ).toEqual(['Databases 2', '  System databases 1', '  Database snapshots 1', '  app']);
    const expanded = buildRows(P, data(loads, { [nodeId.databaseSnapshots(P)]: true })).rows;
    expect(expanded.find((r) => r.label === 'app_snapshot')).toMatchObject({ depth: 2, detail: 'of app' });
  });

  it('nests table child folders and leaf details; errors become retryable rows', () => {
    const t = table(1);
    const objId = nodeId.object(P, 'app', t.objectId);
    const loads: Record<string, LoadState> = {
      [loadKey({ type: 'databases', profileId: P })]: { status: 'loaded', data: [db('app')] },
      [loadKey({ type: 'objects', profileId: P, database: 'app', kind: 'tables' })]: { status: 'loaded', data: [t] },
      [loadKey({ type: 'children', profileId: P, database: 'app', objectId: t.objectId, kind: 'columns' })]: {
        status: 'loaded',
        data: {
          kind: 'columns',
          items: [
            {
              columnId: 1,
              name: 'Id',
              typeName: 'int',
              maxLength: 4,
              precision: 10,
              scale: 0,
              isNullable: false,
              isIdentity: true,
              isComputed: false,
              isPrimaryKey: true,
              isForeignKey: false,
            },
            {
              columnId: 2,
              name: 'Name',
              typeName: 'nvarchar',
              maxLength: 100,
              precision: 0,
              scale: 0,
              isNullable: true,
              isIdentity: false,
              isComputed: false,
              isPrimaryKey: false,
              isForeignKey: false,
            },
          ],
        },
      },
      [loadKey({ type: 'children', profileId: P, database: 'app', objectId: t.objectId, kind: 'keys' })]: {
        status: 'error',
        error: { code: 'permission_denied', kind: 'sql', message: 'Denied.' },
      },
    };
    const expanded = {
      [nodeId.database(P, 'app')]: true,
      [nodeId.folder(P, 'app', 'tables')]: true,
      [objId]: true,
      [`${objId}/c/columns`]: true,
      [`${objId}/c/keys`]: true,
    };
    const { rows } = buildRows(P, data(loads, expanded));
    const tail = rows.slice(rows.findIndex((r) => r.id === objId));
    expect(
      tail
        .slice(0, 7)
        .map((r) => [r.depth, r.prefix ? `${r.prefix}.${r.label}` : r.label, r.detail ?? '', r.icon ?? r.ref.type]),
    ).toEqual([
      [3, 'dbo.T00001', '', 'table'],
      [4, 'Columns', '', 'folder'],
      [5, 'Id', 'PK, int, not null', 'key'],
      [5, 'Name', 'nvarchar(50), null', 'column'],
      [4, 'Keys', '', 'folder'],
      [5, 'Denied.', '', 'status'],
      [4, 'Indexes', '', 'folder'],
    ]);
    expect(tail[5]?.ref).toMatchObject({
      type: 'status',
      status: 'error',
      request: { type: 'children', kind: 'keys' },
    });
    expect(parentIndex(rows, rows.indexOf(tail[2]!))).toBe(rows.indexOf(tail[1]!));
  });

  it('replaces a filtered database subtree with search hits', () => {
    const loads: Record<string, LoadState> = {
      [loadKey({ type: 'databases', profileId: P })]: { status: 'loaded', data: [db('app')] },
      [loadKey({ type: 'search', profileId: P, database: 'app', text: 'ord' })]: {
        status: 'loaded',
        data: { hits: [{ ...table(1), name: 'Orders', category: 'table' }], truncated: true },
      },
    };
    const { rows } = buildRows(P, data(loads, { [nodeId.database(P, 'app')]: true }, { [scopeKey(P, 'app')]: 'ord' }));
    expect(rows.slice(2).map((r) => r.label)).toEqual(['Orders', 'Showing the first 1 matches']);
    expect(rows[2]?.id).toBe(nodeId.object(P, 'app', 1001, true));
  });

  it('flattens 5000 objects quickly and virtualises them to a viewport-sized window', () => {
    const objects = Array.from({ length: 5000 }, (_, i) => table(i));
    const loads: Record<string, LoadState> = {
      [loadKey({ type: 'databases', profileId: P })]: { status: 'loaded', data: [db('big')] },
      [loadKey({ type: 'objects', profileId: P, database: 'big', kind: 'tables' })]: {
        status: 'loaded',
        data: objects,
      },
    };
    const expanded = { [nodeId.database(P, 'big')]: true, [nodeId.folder(P, 'big', 'tables')]: true };
    const started = performance.now();
    const { rows } = buildRows(P, data(loads, expanded));
    const elapsed = performance.now() - started;
    expect(rows).toHaveLength(5000 + 7);
    expect(elapsed).toBeLessThan(50);

    const virtualizer = new Virtualizer<HTMLElement, HTMLElement>({
      count: rows.length,
      getScrollElement: () => ({}) as HTMLElement,
      estimateSize: () => 22,
      overscan: 16,
      scrollMargin: 120,
      initialRect: { width: 260, height: 600 },
      initialOffset: 22 * 2500,
      observeElementRect: (_i, cb) => {
        cb({ width: 260, height: 600 });
        return () => undefined;
      },
      observeElementOffset: (_i, cb) => {
        cb(22 * 2500, false);
        return () => undefined;
      },
      scrollToFn: () => undefined,
      onChange: () => undefined,
    });
    virtualizer._willUpdate();
    const items = virtualizer.getVirtualItems();
    expect(items.length).toBeLessThan(70);
    expect(items[0]!.index).toBeGreaterThan(2400);
    expect(virtualizer.getTotalSize()).toBe(rows.length * 22);
  });
});

describe('load keys', () => {
  it('scope refresh matches only the profile/database (names may contain anything)', () => {
    const k = loadKey({ type: 'objects', profileId: P, database: 'databases', kind: 'views' });
    expect(loadKeyInScope(k, P, 'databases')).toBe(true);
    expect(loadKeyInScope(loadKey({ type: 'databases', profileId: P }), P, 'databases')).toBe(false);
    expect(loadKeyInScope(k, P)).toBe(true);
    expect(loadKeyInScope(k, 'other')).toBe(false);
  });
});
