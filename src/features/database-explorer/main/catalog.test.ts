import { describe, expect, it } from 'vitest';
import {
  buildCompletionItems,
  containsPattern,
  escapeLike,
  mapColumn,
  mapDatabase,
  mapIndex,
  mapKey,
  mapObject,
  mapSearchHit,
  splitKeyColumns,
} from './catalog';

describe('escapeLike', () => {
  it('turns LIKE wildcards and brackets into literal bracket classes', () => {
    expect(escapeLike('a%b_c[d]e')).toBe('a[%]b[_]c[[]d]e');
    expect(containsPattern('100%')).toBe('%100[%]%');
    expect(escapeLike('weird]name')).toBe('weird]name');
  });
});

describe('catalog row mapping', () => {
  it('maps database rows (bit columns may arrive as booleans or 0/1)', () => {
    expect(
      mapDatabase({
        name: 'x',
        databaseId: 7,
        state: 'OFFLINE',
        accessible: false,
        isSystem: 0,
        isSnapshot: 1,
        sourceDatabase: 'src',
        isReadOnly: 1,
        userAccess: 'MULTI_USER',
        compatibilityLevel: null,
      }),
    ).toEqual({
      name: 'x',
      databaseId: 7,
      state: 'OFFLINE',
      accessible: false,
      isSystem: false,
      isSnapshot: true,
      sourceDatabase: 'src',
      isReadOnly: true,
      userAccess: 'MULTI_USER',
      compatibilityLevel: undefined,
    });
  });

  it('trims char(2) object types and keeps synonym targets', () => {
    expect(mapObject({ schema: 'dbo', name: 'T', objectId: 5, type: 'U ' })).toEqual({
      schema: 'dbo',
      name: 'T',
      objectId: 5,
      type: 'U',
    });
    expect(
      mapObject({ schema: 'dbo', name: 's', objectId: 6, type: 'SN', baseObjectName: '[a].[b]' }).baseObjectName,
    ).toBe('[a].[b]');
    expect(mapSearchHit({ schema: 'dbo', name: 'f', objectId: 1, type: 'IF' })?.category).toBe('function');
    expect(mapSearchHit({ schema: 'dbo', name: 'k', objectId: 1, type: 'PK' })).toBeUndefined();
  });

  it('maps columns into ColumnMeta with key flags', () => {
    expect(
      mapColumn({
        columnId: 2,
        name: 'Name',
        typeName: 'nvarchar',
        maxLength: 100,
        precision: 0,
        scale: 0,
        isNullable: true,
        isIdentity: false,
        isComputed: false,
        isRowGuid: false,
        defaultDefinition: null,
        isPrimaryKey: false,
        isForeignKey: true,
      }),
    ).toMatchObject({
      name: 'Name',
      typeName: 'nvarchar',
      maxLength: 100,
      isNullable: true,
      isForeignKey: true,
      defaultDefinition: null,
    });
  });

  it('splits aggregated key/included column lists, keeping DESC markers', () => {
    expect(splitKeyColumns('A\u001fB\u001e')).toEqual([
      { name: 'A', descending: false },
      { name: 'B', descending: true },
    ]);
    expect(splitKeyColumns(null)).toEqual([]);
    expect(
      mapIndex({
        name: 'IX',
        indexId: 2,
        typeDesc: 'CLUSTERED_COLUMNSTORE',
        isUnique: 0,
        isPrimaryKey: 0,
        isUniqueConstraint: 0,
        isDisabled: 0,
        filterDefinition: null,
        keyColumns: 'weird]name\u001e',
        includedColumns: 'x\u001fy',
      }),
    ).toMatchObject({
      typeDesc: 'CLUSTERED COLUMNSTORE',
      keyColumns: ['weird]name DESC'],
      includedColumns: ['x', 'y'],
    });
    expect(mapKey({ name: 'FK', type: 'F', columns: 'a\u001fb', referencedObject: '[s].[t]' })).toEqual({
      name: 'FK',
      type: 'F',
      columns: ['a', 'b'],
      referencedObject: '[s].[t]',
    });
  });

  it('builds completion items grouped by category', () => {
    const items = buildCompletionItems(
      [{ name: 'dbo' }],
      [
        { schema: 'dbo', name: 't', type: 'U ' },
        { schema: 'dbo', name: 'v', type: 'V ' },
        { schema: 'dbo', name: 'p', type: 'P ' },
        { schema: 'dbo', name: 'f', type: 'FN' },
        { schema: 'dbo', name: 'tvf', type: 'TF' },
        { schema: 'dbo', name: 's', type: 'SN' },
      ],
    );
    expect(items).toEqual({
      schemas: ['dbo'],
      tables: [{ schema: 'dbo', name: 't' }],
      views: [{ schema: 'dbo', name: 'v' }],
      procedures: [{ schema: 'dbo', name: 'p' }],
      functions: [
        { schema: 'dbo', name: 'f', tableValued: false },
        { schema: 'dbo', name: 'tvf', tableValued: true },
      ],
      synonyms: [{ schema: 'dbo', name: 's' }],
    });
  });
});
