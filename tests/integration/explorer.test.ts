/**
 * Database explorer metadata against the real test SQL Server (sqlstudio_test fixture). Read-only
 * except one scratch table created/dropped in sqlstudio_test after assertTestDatabase.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { assertTestDatabase } from '../../scripts/db/guard';
import { close, connect, exec } from '../../scripts/db/common';
import type { ColumnNode, ExplorerObject } from '@features/database-explorer/contracts';
import { scriptSelectTop } from '@shared/sql/scripts';
import { quoteIdentifier } from '@shared/sql/identifiers';
import { describeDb, testServer } from './helpers';
import { createHarness, type Harness } from './explorer-harness';

describeDb('database explorer (real SQL Server)', () => {
  let h: Harness;
  const db = () => testServer().database;
  const names = (objs: ExplorerObject[]) => objs.map((o) => `${o.schema}.${o.name}`);
  const find = (objs: ExplorerObject[], schema: string, name: string) => {
    const o = objs.find((x) => x.schema === schema && x.name === name);
    if (!o) throw new Error(`missing ${schema}.${name}`);
    return o;
  };

  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  it('lists databases with state, access and system flags', async () => {
    const dbs = await h.meta.databases(h.adminId);
    const test = dbs.find((d) => d.name === db());
    expect(test).toMatchObject({ state: 'ONLINE', accessible: true, isSystem: false });
    expect(test?.compatibilityLevel).toBeGreaterThan(100);
    expect(dbs.find((d) => d.name === 'master')).toMatchObject({ isSystem: true, accessible: true });
  });

  it('flags database snapshots with their source database', async () => {
    const snapshot = `${db()}_snap_${randomBytes(4).toString('hex')}`;
    const conn = await connect(testServer(), db());
    try {
      await assertTestDatabase(conn);
      // A snapshot needs one sparse file per data file of the source database.
      await exec(
        conn,
        `DECLARE @dir nvarchar(4000) = CAST(SERVERPROPERTY('InstanceDefaultDataPath') AS nvarchar(4000));
         DECLARE @files nvarchar(max) = (
           SELECT STRING_AGG(CAST('(NAME = ' + QUOTENAME(name) + ', FILENAME = N''' + @dir + '${snapshot}_' + name + '.ss'')' AS nvarchar(max)), ', ')
           FROM sys.database_files WHERE type = 0);
         EXEC (N'CREATE DATABASE ${quoteIdentifier(snapshot)} ON ' + @files + N' AS SNAPSHOT OF ${quoteIdentifier(db())}');`,
      );
      await h.meta.refresh(h.adminId);
      const dbs = await h.meta.databases(h.adminId);
      expect(dbs.find((d) => d.name === snapshot)).toMatchObject({
        isSnapshot: true,
        sourceDatabase: db(),
        isSystem: false,
      });
      expect(dbs.find((d) => d.name === db())).toMatchObject({ isSnapshot: false, sourceDatabase: undefined });
    } finally {
      await exec(conn, `IF DB_ID(N'${snapshot}') IS NOT NULL DROP DATABASE ${quoteIdentifier(snapshot)};`);
      await close(conn);
      await h.meta.refresh(h.adminId);
    }
  });

  it('lists tables, views, procedures, functions and synonyms including unusual names', async () => {
    const tables = await h.meta.objects(h.adminId, db(), 'tables');
    expect(tables).toHaveLength(15);
    expect(names(tables)).toEqual(
      expect.arrayContaining([
        'sales.Orders',
        'dbo.weird]name',
        'weird schema.select',
        'dbo.Ünïcødé Tåble',
        'dbo.dotted.table.name',
      ]),
    );
    expect(tables.every((t) => t.type === 'U' && t.objectId > 0)).toBe(true);
    expect(names(await h.meta.objects(h.adminId, db(), 'views')).sort()).toEqual([
      'dbo.vw_CustomerOrders',
      'sales.vw_Summary',
    ]);
    const procs = await h.meta.objects(h.adminId, db(), 'procedures');
    expect(procs).toHaveLength(7);
    expect(names(procs)).toContain('dbo.usp_Encrypted');
    const fns = await h.meta.objects(h.adminId, db(), 'functions');
    expect(fns.map((f) => [f.name, f.type])).toEqual([
      ['fn_CustomerOrders', 'IF'],
      ['fn_OrderTotal', 'FN'],
      ['fn_TopProducts', 'TF'],
    ]);
    const [syn] = await h.meta.objects(h.adminId, db(), 'synonyms');
    expect(syn).toMatchObject({
      schema: 'dbo',
      name: 'syn_Customers',
      type: 'SN',
      baseObjectName: '[sales].[Customers]',
    });
    expect(await h.meta.objects(h.adminId, db(), 'schemas')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'weird schema' }),
        expect.objectContaining({ name: 'audit' }),
      ]),
    );
  });

  it('loads columns with PK, FK, identity, computed and default flags', async () => {
    const tables = await h.meta.objects(h.adminId, db(), 'tables');
    const orders = find(tables, 'sales', 'Orders');
    const res = await h.meta.children(h.adminId, db(), orders.objectId, 'columns');
    expect(res.kind).toBe('columns');
    const cols = res.items as ColumnNode[];
    const byName = Object.fromEntries(cols.map((c) => [c.name, c]));
    expect(cols[0]?.name).toBe('OrderId');
    expect(byName.OrderId).toMatchObject({ typeName: 'int', isPrimaryKey: true, isIdentity: true, isNullable: false });
    expect(byName.CustomerId).toMatchObject({ isForeignKey: true, isPrimaryKey: false });
    expect(byName.Status).toMatchObject({ typeName: 'varchar', maxLength: 20, defaultDefinition: "('Open')" });

    const lines = find(tables, 'sales', 'OrderLines');
    const lineCols = (await h.meta.children(h.adminId, db(), lines.objectId, 'columns')).items as ColumnNode[];
    expect(lineCols.filter((c) => c.isPrimaryKey).map((c) => c.name)).toEqual(['OrderId', 'LineNumber']);
    expect(lineCols.find((c) => c.name === 'LineTotal')).toMatchObject({ isComputed: true });

    const weird = find(tables, 'dbo', 'weird]name');
    const weirdCols = await h.meta.columns(h.adminId, db(), 'dbo', 'weird]name');
    expect(weirdCols.length).toBeGreaterThan(0);
    expect(scriptSelectTop({ schema: weird.schema, name: weird.name }, weirdCols, 10)).toContain(
      'FROM [dbo].[weird]]name]',
    );
    expect((await h.meta.columns(h.adminId, db(), 'weird schema', 'select')).length).toBeGreaterThan(0);
    expect((await h.meta.columns(h.adminId, db(), 'dbo', 'Ünïcødé Tåble')).length).toBeGreaterThan(0);
    expect(await h.meta.columns(h.adminId, db(), 'dbo', 'does not exist')).toEqual([]);
  });

  it('loads keys (composite FK), indexes (included, filtered, DESC), triggers and parameters', async () => {
    const tables = await h.meta.objects(h.adminId, db(), 'tables');
    const notes = find(tables, 'sales', 'OrderLineNotes');
    const keys = await h.meta.children(h.adminId, db(), notes.objectId, 'keys');
    expect(keys.items).toEqual(
      expect.arrayContaining([
        { name: 'PK_OrderLineNotes', type: 'PK', columns: ['NoteId'] },
        {
          name: 'FK_OrderLineNotes_OrderLines',
          type: 'F',
          columns: ['OrderId', 'LineNumber'],
          referencedObject: '[sales].[OrderLines]',
        },
      ]),
    );

    const orders = find(tables, 'sales', 'Orders');
    const idx = await h.meta.children(h.adminId, db(), orders.objectId, 'indexes');
    expect(idx.items).toEqual([
      expect.objectContaining({
        name: 'PK_Orders',
        isPrimaryKey: true,
        typeDesc: 'CLUSTERED',
        keyColumns: ['OrderId'],
      }),
      expect.objectContaining({
        name: 'IX_Orders_Customer',
        keyColumns: ['CustomerId', 'OrderDate DESC'],
        includedColumns: [],
      }),
      expect.objectContaining({
        name: 'IX_Orders_Open',
        keyColumns: ['OrderDate'],
        includedColumns: ['CustomerId'],
        filterDefinition: "([Status]='Open')",
      }),
    ]);

    const customers = find(tables, 'sales', 'Customers');
    const triggers = await h.meta.children(h.adminId, db(), customers.objectId, 'triggers');
    expect(triggers.items).toEqual([
      expect.objectContaining({
        name: 'trg_Customers_Audit',
        isDisabled: false,
        isInsteadOf: false,
        events: ['INSERT', 'UPDATE'],
      }),
    ]);

    const procs = await h.meta.objects(h.adminId, db(), 'procedures');
    const withParams = find(procs, 'dbo', 'usp_WithParams');
    const params = await h.meta.children(h.adminId, db(), withParams.objectId, 'parameters');
    expect(params.items.map((p) => ('isOutput' in p ? [p.name, p.isOutput] : []))).toEqual([
      ['@CustomerId', false],
      ['@Country', false],
      ['@Limit', false],
      ['@Total', true],
      ['@Label', true],
    ]);
  });

  it('searches names with LIKE wildcards escaped, across object types, with a limit', async () => {
    const hits = (text: string) => h.meta.search(h.adminId, db(), text, 200).then((r) => names(r.hits));
    expect(await hits('weird]')).toEqual(['dbo.weird]name']);
    expect(await hits('_')).toEqual(
      expect.arrayContaining(['dbo.usp_WithParams', 'dbo.vw_CustomerOrders', 'dbo.syn_Customers']),
    );
    expect(await hits('%')).toEqual([]);
    expect(await hits('[')).toEqual([]);
    expect(await hits('dotted.table')).toEqual(['dbo.dotted.table.name']);
    expect(await hits('weird schema.sel')).toEqual(['weird schema.select']);
    const orders = await h.meta.search(h.adminId, db(), 'Order', 200);
    expect(orders.hits[0]?.name).toMatch(/^Order/);
    expect(new Set(orders.hits.map((x) => x.category))).toEqual(new Set(['table', 'view', 'function']));
    const limited = await h.meta.search(h.adminId, db(), 'e', 3);
    expect(limited.hits).toHaveLength(3);
    expect(limited.truncated).toBe(true);
  });

  it('serves repeated requests from cache, and refresh re-queries (scratch table appears only after refresh)', async () => {
    const before = h.queries();
    await h.meta.objects(h.adminId, db(), 'tables');
    await h.meta.objects(h.adminId, db(), 'tables');
    expect(h.queries()).toBe(before); // already loaded by earlier tests
    const tables = await h.meta.objects(h.adminId, db(), 'tables');
    const orders = find(tables, 'sales', 'Orders');
    await h.meta.children(h.adminId, db(), orders.objectId, 'columns');
    const afterExpand = h.queries();
    await h.meta.children(h.adminId, db(), orders.objectId, 'columns');
    expect(h.queries()).toBe(afterExpand);

    const scratch = `it_explorer_${randomBytes(4).toString('hex')}`;
    const conn = await connect(testServer(), db());
    try {
      await assertTestDatabase(conn);
      await exec(conn, `CREATE TABLE dbo.${scratch} (id int NOT NULL);`);
      expect((await h.meta.objects(h.adminId, db(), 'tables')).some((t) => t.name === scratch)).toBe(false);
      await h.meta.refresh(h.adminId, db());
      expect((await h.meta.objects(h.adminId, db(), 'tables')).some((t) => t.name === scratch)).toBe(true);
      expect(h.queries()).toBe(afterExpand + 1);
    } finally {
      await assertTestDatabase(conn);
      await exec(conn, `DROP TABLE IF EXISTS dbo.${scratch};`);
      await close(conn);
    }
    h.meta.refresh(h.adminId, db());
    expect((await h.meta.objects(h.adminId, db(), 'tables')).some((t) => t.name === scratch)).toBe(false);
  });

  it('deduplicates concurrent loads of the same node', async () => {
    h.meta.refresh(h.adminId, db());
    const before = h.queries();
    await Promise.all([1, 2, 3].map(() => h.meta.objects(h.adminId, db(), 'views')));
    expect(h.queries()).toBe(before + 1);
  });

  it('returns a cheap completion snapshot', async () => {
    const items = await h.meta.completionItems(h.adminId, db());
    expect(items.schemas).toEqual(expect.arrayContaining(['dbo', 'sales', 'hr', 'weird schema', 'audit']));
    expect(items.tables).toEqual(expect.arrayContaining([{ schema: 'sales', name: 'Orders' }]));
    expect(items.tables).toHaveLength(15);
    expect(items.views).toHaveLength(2);
    expect(items.procedures).toHaveLength(7);
    expect(items.functions).toEqual(
      expect.arrayContaining([
        { schema: 'dbo', name: 'fn_OrderTotal', tableValued: false },
        { schema: 'dbo', name: 'fn_CustomerOrders', tableValued: true },
      ]),
    );
    expect(items.synonyms).toEqual([{ schema: 'dbo', name: 'syn_Customers' }]);
  });

  it('respects the limited login: hr and dbo objects are hidden, inaccessible databases are flagged', async () => {
    const dbs = await h.meta.databases(h.limitedId);
    expect(dbs.find((d) => d.name === db())?.accessible).toBe(true);
    expect(dbs.find((d) => d.name === 'model')?.accessible).toBe(false);
    const tables = names(await h.meta.objects(h.limitedId, db(), 'tables'));
    expect(tables).toEqual(expect.arrayContaining(['sales.Orders', 'sales.Customers']));
    expect(tables.some((t) => t.startsWith('hr.') || t.startsWith('dbo.'))).toBe(false);
    expect(names(await h.meta.objects(h.limitedId, db(), 'procedures'))).toEqual([]);
    expect(names((await h.meta.search(h.limitedId, db(), 'Employees', 200)).hits)).toEqual([]);

    await expect(h.meta.objects(h.limitedId, 'model', 'tables')).rejects.toMatchObject({
      code: 'permission_denied',
      details: expect.objectContaining({ number: 916 }),
    });
    // The metadata connection survives the permission error.
    expect((await h.meta.objects(h.limitedId, db(), 'views')).length).toBeGreaterThan(0);
  });

  it('clears the cache on disconnect', async () => {
    await h.meta.databases(h.limitedId);
    expect(h.meta.cache.size(h.limitedId)).toBeGreaterThan(0);
    await h.manager.disconnect(h.limitedId);
    expect(h.meta.cache.size(h.limitedId)).toBe(0);
  });
});
