/** Inspector catalog SQL + row mapping. Pure; queries run through ExplorerMetadata (cached, serial). */
import { formatSqlType } from '@shared/sql/scripts';
import {
  INDEXES_SQL,
  splitKeyColumns,
  splitList,
  TRIGGERS_SQL,
  TYPE_NAME_SQL,
  USER_TYPE_SQL,
} from '@features/database-explorer/main/catalog';
import type {
  InspectorColumn,
  InspectorConstraint,
  InspectorForeignKey,
  InspectorIndex,
  InspectorTrigger,
  RoutineParameter,
} from '../contracts';

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0));
const bool = (v: unknown): boolean => v === true || v === 1;
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const strOrNull = (v: unknown): string | null => (v == null ? null : String(v));

/** @qualified = qualifiedName(schema, name) (bracket-quoted parameter value). */
export const RESOLVE_SQL = `
SELECT o.object_id AS objectId, o.type, s.name AS [schema], o.name
FROM sys.objects AS o JOIN sys.schemas AS s ON s.schema_id = o.schema_id
WHERE o.object_id = OBJECT_ID(@qualified)`;

export const TABLE_COLUMNS_SQL = `
SELECT c.column_id AS columnId, c.name, ${TYPE_NAME_SQL} AS typeName, ${USER_TYPE_SQL} AS userTypeName,
  c.max_length AS maxLength, c.precision, c.scale, c.is_nullable AS isNullable, c.is_identity AS isIdentity,
  c.is_computed AS isComputed, c.is_rowguidcol AS isRowGuid, c.is_sparse AS isSparse, c.collation_name AS collation,
  CAST(idc.seed_value AS nvarchar(40)) AS identitySeed, CAST(idc.increment_value AS nvarchar(40)) AS identityIncrement,
  dc.name AS defaultName, dc.definition AS defaultDefinition,
  cc.definition AS computedDefinition, cc.is_persisted AS isPersisted,
  CAST(CASE WHEN EXISTS (
    SELECT 1 FROM sys.indexes AS i JOIN sys.index_columns AS ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
    WHERE i.object_id = c.object_id AND i.is_primary_key = 1 AND ic.column_id = c.column_id) THEN 1 ELSE 0 END AS bit) AS isPrimaryKey
FROM sys.columns AS c
JOIN sys.types AS t ON t.user_type_id = c.user_type_id
LEFT JOIN sys.identity_columns AS idc ON idc.object_id = c.object_id AND idc.column_id = c.column_id
LEFT JOIN sys.default_constraints AS dc ON dc.object_id = c.default_object_id
LEFT JOIN sys.computed_columns AS cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id
WHERE c.object_id = @objectId
ORDER BY c.column_id`;

export function mapInspectorColumn(r: Record<string, unknown>): InspectorColumn {
  return {
    columnId: num(r.columnId),
    name: str(r.name),
    typeName: str(r.typeName),
    userTypeName: strOrNull(r.userTypeName),
    maxLength: num(r.maxLength),
    precision: num(r.precision),
    scale: num(r.scale),
    isNullable: bool(r.isNullable),
    isIdentity: bool(r.isIdentity),
    isComputed: bool(r.isComputed),
    isRowGuid: bool(r.isRowGuid),
    isSparse: bool(r.isSparse),
    collation: strOrNull(r.collation),
    identitySeed: strOrNull(r.identitySeed),
    identityIncrement: strOrNull(r.identityIncrement),
    defaultName: strOrNull(r.defaultName),
    defaultDefinition: strOrNull(r.defaultDefinition),
    computedDefinition: strOrNull(r.computedDefinition),
    isPersisted: bool(r.isPersisted),
    isPrimaryKey: bool(r.isPrimaryKey),
    foreignKeys: [],
  };
}

/** One row per FK column. Referenced objects/columns the login can't see come back NULL. */
export const FOREIGN_KEYS_SQL = `
SELECT fk.name, pc.name AS columnName, rc.name AS referencedColumn, fkc.constraint_column_id AS ordinal,
  QUOTENAME(OBJECT_SCHEMA_NAME(fk.referenced_object_id)) + N'.' + QUOTENAME(OBJECT_NAME(fk.referenced_object_id)) AS referencedObject,
  fk.delete_referential_action_desc AS onDelete, fk.update_referential_action_desc AS onUpdate,
  fk.is_disabled AS isDisabled, fk.is_not_trusted AS isNotTrusted
FROM sys.foreign_keys AS fk
JOIN sys.foreign_key_columns AS fkc ON fkc.constraint_object_id = fk.object_id
JOIN sys.columns AS pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
LEFT JOIN sys.columns AS rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id
WHERE fk.parent_object_id = @objectId
ORDER BY fk.name, fkc.constraint_column_id`;

export const NOT_VISIBLE = '(not visible)';

export function groupForeignKeys(rows: Record<string, unknown>[]): InspectorForeignKey[] {
  const byName = new Map<string, InspectorForeignKey>();
  for (const r of rows) {
    const name = str(r.name);
    let fk = byName.get(name);
    if (!fk) {
      fk = {
        name,
        columns: [],
        referencedObject: strOrNull(r.referencedObject) ?? NOT_VISIBLE,
        referencedColumns: [],
        onDelete: str(r.onDelete),
        onUpdate: str(r.onUpdate),
        isDisabled: bool(r.isDisabled),
        isNotTrusted: bool(r.isNotTrusted),
      };
      byName.set(name, fk);
    }
    fk.columns.push(str(r.columnName));
    fk.referencedColumns.push(strOrNull(r.referencedColumn) ?? '?');
  }
  return [...byName.values()];
}

/** Attaches FK references to their columns (a column can be in several FKs). */
export function attachForeignKeys(columns: InspectorColumn[], fks: InspectorForeignKey[]): void {
  const byName = new Map(columns.map((c) => [c.name, c]));
  for (const fk of fks) {
    fk.columns.forEach((col, i) => {
      byName.get(col)?.foreignKeys.push({
        constraint: fk.name,
        referencedObject: fk.referencedObject,
        referencedColumn: fk.referencedColumns[i] ?? '?',
      });
    });
  }
}

export { INDEXES_SQL, TRIGGERS_SQL };

export function mapInspectorIndex(r: Record<string, unknown>): InspectorIndex {
  return {
    name: str(r.name),
    indexId: num(r.indexId),
    typeDesc: str(r.typeDesc).replaceAll('_', ' '),
    isUnique: bool(r.isUnique),
    isPrimaryKey: bool(r.isPrimaryKey),
    isUniqueConstraint: bool(r.isUniqueConstraint),
    isDisabled: bool(r.isDisabled),
    filterDefinition: strOrNull(r.filterDefinition),
    keyColumns: splitKeyColumns(r.keyColumns),
    includedColumns: splitList(r.includedColumns),
  };
}

export const CONSTRAINTS_SQL = `
SELECT kc.name, CASE kc.type WHEN 'PK' THEN N'PRIMARY KEY' ELSE N'UNIQUE' END AS type,
  (SELECT STRING_AGG(CAST(c.name AS nvarchar(max)), NCHAR(31)) WITHIN GROUP (ORDER BY ic.key_ordinal)
   FROM sys.index_columns AS ic JOIN sys.columns AS c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
   WHERE ic.object_id = kc.parent_object_id AND ic.index_id = kc.unique_index_id AND ic.key_ordinal > 0) AS columns,
  CAST(NULL AS nvarchar(max)) AS definition, CAST(0 AS bit) AS isDisabled, CASE kc.type WHEN 'PK' THEN 0 ELSE 1 END AS sortKey
FROM sys.key_constraints AS kc WHERE kc.parent_object_id = @objectId
UNION ALL
SELECT cc.name, N'CHECK', CAST(COL_NAME(cc.parent_object_id, NULLIF(cc.parent_column_id, 0)) AS nvarchar(max)), cc.definition, cc.is_disabled, 2
FROM sys.check_constraints AS cc WHERE cc.parent_object_id = @objectId
UNION ALL
SELECT dc.name, N'DEFAULT', CAST(COL_NAME(dc.parent_object_id, dc.parent_column_id) AS nvarchar(max)), dc.definition, CAST(0 AS bit), 3
FROM sys.default_constraints AS dc WHERE dc.parent_object_id = @objectId
ORDER BY sortKey, name`;

export function mapConstraint(r: Record<string, unknown>): InspectorConstraint {
  return {
    name: str(r.name),
    type: str(r.type) as InspectorConstraint['type'],
    columns: splitList(r.columns),
    definition: strOrNull(r.definition),
    isDisabled: bool(r.isDisabled),
  };
}

export function mapInspectorTrigger(r: Record<string, unknown>): InspectorTrigger {
  return {
    name: str(r.name),
    isDisabled: bool(r.isDisabled),
    isInsteadOf: bool(r.isInsteadOf),
    events: splitList(r.events),
  };
}

// ---- routines ----------------------------------------------------------------------------------

export const ROUTINE_SQL = `
SELECT o.object_id AS objectId, o.type, s.name AS [schema], o.name, m.definition,
  CAST(OBJECTPROPERTY(o.object_id, 'IsEncrypted') AS int) AS isEncrypted
FROM sys.objects AS o
JOIN sys.schemas AS s ON s.schema_id = o.schema_id
LEFT JOIN sys.sql_modules AS m ON m.object_id = o.object_id
WHERE o.object_id = OBJECT_ID(@qualified)`;

export const ROUTINE_PARAMETERS_SQL = `
SELECT p.parameter_id AS parameterId, p.name, ${TYPE_NAME_SQL} AS typeName, ${USER_TYPE_SQL} AS userTypeName,
  p.max_length AS maxLength, p.precision, p.scale, p.is_output AS isOutput, p.has_default_value AS hasDefault,
  p.is_readonly AS isReadOnly
FROM sys.parameters AS p
JOIN sys.types AS t ON t.user_type_id = p.user_type_id
WHERE p.object_id = @objectId
ORDER BY p.parameter_id`;

export function mapRoutineParameter(r: Record<string, unknown>, defaults: Map<string, string>): RoutineParameter {
  const name = str(r.name);
  const defaultValue = defaults.get(name.toLowerCase()) ?? null;
  const isOutput = bool(r.isOutput);
  return {
    parameterId: num(r.parameterId),
    name,
    typeName: str(r.typeName),
    userTypeName: strOrNull(r.userTypeName),
    maxLength: num(r.maxLength),
    precision: num(r.precision),
    scale: num(r.scale),
    isOutput,
    hasDefault: bool(r.hasDefault) || defaultValue !== null,
    isReadOnly: bool(r.isReadOnly),
    direction: isOutput ? 'INOUT' : 'IN',
    defaultValue,
  };
}

const TABLE_VALUED = new Set(['IF', 'TF', 'FT']);

/** Scalar functions: the parameter_id 0 row's type; table-valued: TABLE; others null. */
export function returnTypeOf(type: string, returnRow: RoutineParameter | undefined): string | null {
  if (TABLE_VALUED.has(type)) return 'TABLE';
  if (!returnRow) return null;
  return returnRow.userTypeName ?? formatSqlType(returnRow);
}
