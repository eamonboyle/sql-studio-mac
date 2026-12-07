/**
 * Schema inspector details against the real test SQL Server (sqlstudio_test fixture). Read-only,
 * except one guarded GRANT/REVOKE EXECUTE (dbo.usp_WithParams, dbo.usp_MultiResult) for the
 * limited login, revoked in `finally`.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { assertTestDatabase } from '../../scripts/db/guard';
import { close, connect, exec } from '../../scripts/db/common';
import { loadRoutine, loadTable } from '@features/schema-inspector/main/inspector';
import { scriptAlterFromDefinition, scriptExecute } from '@shared/sql/scripts';
import { describeDb, testServer } from './helpers';
import { createHarness, LIMITED_USER, type Harness } from './explorer-harness';

describeDb('schema inspector (real SQL Server)', () => {
  let h: Harness;
  const db = () => testServer().database;
  const table = (schema: string, name: string, profile = () => h.adminId) =>
    loadTable(h.meta, profile(), db(), schema, name);
  const routine = (schema: string, name: string, profile = () => h.adminId) =>
    loadRoutine(h.meta, profile(), db(), schema, name);

  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  it('describes sales.Orders columns: PK, FK target, identity, defaults, check and indexes', async () => {
    const t = await table('sales', 'Orders');
    expect(t).toMatchObject({ schema: 'sales', name: 'Orders', type: 'U' });
    const col = (n: string) => t!.columns.find((c) => c.name === n)!;
    expect(col('OrderId')).toMatchObject({
      typeName: 'int',
      isPrimaryKey: true,
      isIdentity: true,
      identitySeed: '1',
      identityIncrement: '1',
      isNullable: false,
      foreignKeys: [],
    });
    expect(col('CustomerId').foreignKeys).toEqual([
      { constraint: 'FK_Orders_Customers', referencedObject: '[sales].[Customers]', referencedColumn: 'CustomerId' },
    ]);
    expect(col('Status')).toMatchObject({
      typeName: 'varchar',
      maxLength: 20,
      collation: expect.any(String),
      defaultName: 'DF_Orders_Status',
      defaultDefinition: "('Open')",
    });
    expect(col('OrderDate').collation).toBeNull();
    expect(t!.constraints.map((c) => [c.type, c.name])).toEqual([
      ['PRIMARY KEY', 'PK_Orders'],
      ['CHECK', 'CK_Orders_Status'],
      ['DEFAULT', 'DF_Orders_Date'],
      ['DEFAULT', 'DF_Orders_Status'],
    ]);
    expect(t!.constraints.find((c) => c.type === 'CHECK')).toMatchObject({
      columns: ['Status'],
      definition: expect.stringContaining("'Shipped'"),
    });
    expect(t!.indexes.find((i) => i.name === 'IX_Orders_Customer')?.keyColumns).toEqual([
      { name: 'CustomerId', descending: false },
      { name: 'OrderDate', descending: true },
    ]);
    expect(t!.indexes.find((i) => i.name === 'IX_Orders_Open')).toMatchObject({
      filterDefinition: "([Status]='Open')",
      includedColumns: ['CustomerId'],
      isUnique: false,
    });
  });

  it('describes computed columns, composite FKs with actions, unique constraints and triggers', async () => {
    const lines = await table('sales', 'OrderLines');
    const total = lines!.columns.find((c) => c.name === 'LineTotal')!;
    expect(total).toMatchObject({
      isComputed: true,
      isPersisted: true,
      computedDefinition: expect.stringContaining('[Quantity]'),
    });
    expect(lines!.foreignKeys.find((f) => f.name === 'FK_OrderLines_Orders')).toMatchObject({
      onDelete: 'CASCADE',
      onUpdate: 'NO_ACTION',
    });

    const notes = await table('sales', 'OrderLineNotes');
    expect(notes!.foreignKeys).toEqual([
      expect.objectContaining({
        name: 'FK_OrderLineNotes_OrderLines',
        columns: ['OrderId', 'LineNumber'],
        referencedObject: '[sales].[OrderLines]',
        referencedColumns: ['OrderId', 'LineNumber'],
      }),
    ]);

    const customers = await table('sales', 'Customers');
    expect(customers!.columns.find((c) => c.name === 'FullName')).toMatchObject({
      isComputed: true,
      isPersisted: false,
    });
    expect(customers!.constraints.find((c) => c.name === 'UQ_Customers_Email')).toMatchObject({
      type: 'UNIQUE',
      columns: ['Email'],
    });
    expect(customers!.triggers).toEqual([
      { name: 'trg_Customers_Audit', isDisabled: false, isInsteadOf: false, events: ['INSERT', 'UPDATE'] },
    ]);
    expect(customers!.indexes.find((i) => i.name === 'IX_Customers_Inactive')?.filterDefinition).toBe(
      '([IsActive]=(0))',
    );

    expect((await table('dbo', 'weird]name'))?.name).toBe('weird]name');
    expect((await table('weird schema', 'select'))?.schema).toBe('weird schema');
    expect(await table('dbo', 'nope')).toBeNull();
    expect(await table('dbo', 'usp_WithParams')).toBeNull();
    const view = await table('dbo', 'vw_CustomerOrders');
    expect(view).toMatchObject({ type: 'V', indexes: [] });
    expect(view!.columns.length).toBeGreaterThan(0);
  });

  it('returns procedure definitions and parameters with directions and parsed defaults', async () => {
    const r = await routine('dbo', 'usp_WithParams');
    expect(r).toMatchObject({ type: 'P', returnType: null });
    expect(r.definition).toContain('CREATE PROCEDURE dbo.usp_WithParams');
    expect(r.definitionUnavailableReason).toBeUndefined();
    expect(r.parameters.map((p) => [p.name, p.direction, p.defaultValue])).toEqual([
      ['@CustomerId', 'IN', null],
      ['@Country', 'IN', "'US'"],
      ['@Limit', 'IN', '10'],
      ['@Total', 'INOUT', null],
      ['@Label', 'INOUT', "N'default'"],
    ]);
    expect(scriptAlterFromDefinition(r.definition!)).toContain('ALTER PROCEDURE dbo.usp_WithParams');
    expect(scriptExecute({ schema: 'dbo', name: 'usp_WithParams' }, r.parameters)).toContain(
      '@Country = <@Country, char(2), >, -- optional',
    );

    const scalar = await routine('dbo', 'fn_OrderTotal');
    expect(scalar).toMatchObject({ type: 'FN', returnType: 'decimal(18,2)' });
    expect(scalar.parameters.map((p) => p.name)).toEqual(['@OrderId']);
    expect(await routine('dbo', 'fn_CustomerOrders')).toMatchObject({ type: 'IF', returnType: 'TABLE' });
    expect(await routine('dbo', 'fn_TopProducts')).toMatchObject({ type: 'TF', returnType: 'TABLE' });
    expect((await routine('sales', 'vw_Summary')).definition).toContain('CREATE VIEW');
  });

  it('explains encrypted and missing definitions instead of inventing one', async () => {
    expect(await routine('dbo', 'usp_Encrypted')).toMatchObject({
      type: 'P',
      definition: null,
      definitionUnavailableReason: 'encrypted',
    });
    expect(await routine('dbo', 'usp_DoesNotExist')).toMatchObject({
      objectId: null,
      definition: null,
      definitionUnavailableReason: 'not_found',
    });
  });

  it('limited login: denied objects are hidden, VIEW DEFINITION denied → permission', async () => {
    const limited = () => h.limitedId;
    expect(await table('hr', 'Employees', limited)).toBeNull();
    // Visible through SELECT on schema sales, but no VIEW DEFINITION.
    expect(await routine('sales', 'vw_Summary', limited)).toMatchObject({
      type: 'V',
      definition: null,
      definitionUnavailableReason: 'permission',
    });
    // No permission at all on dbo.usp_WithParams: SQL Server hides it entirely.
    expect(await routine('dbo', 'usp_WithParams', limited)).toMatchObject({ definitionUnavailableReason: 'not_found' });
    const orders = await table('sales', 'Orders', limited);
    expect(orders!.columns.find((c) => c.name === 'Status')?.defaultDefinition).toBeNull();

    const admin = await connect(testServer(), db());
    try {
      await assertTestDatabase(admin);
      await exec(
        admin,
        `GRANT EXECUTE ON OBJECT::dbo.usp_WithParams TO ${LIMITED_USER};
        GRANT EXECUTE ON OBJECT::dbo.usp_MultiResult TO ${LIMITED_USER};`,
      );
      h.meta.refresh(h.limitedId, db());
      // EXECUTE makes a procedure visible, but without VIEW DEFINITION its definition is NULL.
      const r = await routine('dbo', 'usp_MultiResult', limited);
      expect(r).toMatchObject({ type: 'P', definition: null, definitionUnavailableReason: 'permission' });
      // DENY VIEW DEFINITION hides the object entirely, even with EXECUTE.
      expect(await routine('dbo', 'usp_WithParams', limited)).toMatchObject({
        definitionUnavailableReason: 'not_found',
      });
    } finally {
      await assertTestDatabase(admin);
      await exec(
        admin,
        `REVOKE EXECUTE ON OBJECT::dbo.usp_WithParams FROM ${LIMITED_USER};
        REVOKE EXECUTE ON OBJECT::dbo.usp_MultiResult FROM ${LIMITED_USER};`,
      );
      await close(admin);
    }
  });

  it('caches details until refresh', async () => {
    await table('sales', 'Customers');
    const before = h.queries();
    await table('sales', 'Customers');
    await routine('dbo', 'usp_WithParams');
    expect(h.queries()).toBe(before);
    h.meta.refresh(h.adminId, db());
    await table('sales', 'Customers');
    expect(h.queries()).toBe(before + 6);
  });
});
