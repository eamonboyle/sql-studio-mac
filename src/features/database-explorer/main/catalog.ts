/**
 * Catalog SQL for the explorer + row → model mapping. Pure (no tedious): the SQL runs through
 * ConnectionManager.runMetadataQuery as parameterised sp_executesql statements. Object names are
 * never concatenated into SQL: objects are addressed by object_id (@objectId) or OBJECT_ID(@qualified)
 * where @qualified is a quoteIdentifier-built parameter value.
 */
import type {
  ColumnNode,
  CompletionItems,
  DatabaseInfo,
  ExplorerObject,
  IndexNode,
  KeyNode,
  ObjectKind,
  ParameterNode,
  SearchHit,
  TriggerNode,
} from '../contracts';
import { categoryOf } from '../contracts';

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0));
const bool = (v: unknown): boolean => v === true || v === 1;
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const strOrNull = (v: unknown): string | null => (v == null ? null : String(v));
const trimType = (v: unknown): string => str(v).trim();

/** Splits a STRING_AGG list built with CHAR(31) separators ('' → []). */
export function splitList(v: unknown): string[] {
  const s = str(v);
  return s === '' ? [] : s.split('\u001f');
}

/**
 * The column's declared type for display/scripts: alias types (CREATE TYPE ... FROM nvarchar(50))
 * resolve to their base system type; CLR (geography, hierarchyid) and table types keep their name.
 * `t` = sys.types on user_type_id.
 */
export const TYPE_NAME_SQL = `CASE WHEN t.is_user_defined = 1 AND t.is_assembly_type = 0 AND t.is_table_type = 0
    THEN TYPE_NAME(t.system_type_id) ELSE t.name END`;
export const USER_TYPE_SQL = `CASE WHEN t.is_user_defined = 1 THEN QUOTENAME(SCHEMA_NAME(t.schema_id)) + N'.' + QUOTENAME(t.name) END`;

// ---- databases ---------------------------------------------------------------------------------

export const DATABASES_SQL = `
SELECT d.name, d.database_id AS databaseId, d.state_desc AS state,
  CAST(CASE WHEN d.state = 0 AND HAS_DBACCESS(d.name) = 1 THEN 1 ELSE 0 END AS bit) AS accessible,
  CAST(CASE WHEN d.database_id <= 4 OR d.is_distributor = 1 THEN 1 ELSE 0 END AS bit) AS isSystem,
  CAST(CASE WHEN d.source_database_id IS NOT NULL THEN 1 ELSE 0 END AS bit) AS isSnapshot,
  DB_NAME(d.source_database_id) AS sourceDatabase,
  d.is_read_only AS isReadOnly, d.user_access_desc AS userAccess, d.compatibility_level AS compatibilityLevel
FROM sys.databases AS d
ORDER BY d.name`;

export function mapDatabase(r: Record<string, unknown>): DatabaseInfo {
  return {
    name: str(r.name),
    databaseId: num(r.databaseId),
    state: str(r.state),
    accessible: bool(r.accessible),
    isSystem: bool(r.isSystem),
    isSnapshot: bool(r.isSnapshot),
    sourceDatabase: r.sourceDatabase == null ? undefined : str(r.sourceDatabase),
    isReadOnly: bool(r.isReadOnly),
    userAccess: str(r.userAccess),
    compatibilityLevel: r.compatibilityLevel == null ? undefined : num(r.compatibilityLevel),
  };
}

// ---- objects -----------------------------------------------------------------------------------

const OBJECT_COLUMNS = `s.name AS [schema], o.name, o.object_id AS objectId, o.type`;

export const OBJECTS_SQL: Record<ObjectKind, string> = {
  tables: `SELECT ${OBJECT_COLUMNS} FROM sys.tables AS o JOIN sys.schemas AS s ON s.schema_id = o.schema_id
WHERE o.is_ms_shipped = 0 ORDER BY s.name, o.name`,
  views: `SELECT ${OBJECT_COLUMNS} FROM sys.views AS o JOIN sys.schemas AS s ON s.schema_id = o.schema_id
WHERE o.is_ms_shipped = 0 ORDER BY s.name, o.name`,
  procedures: `SELECT ${OBJECT_COLUMNS} FROM sys.procedures AS o JOIN sys.schemas AS s ON s.schema_id = o.schema_id
WHERE o.is_ms_shipped = 0 ORDER BY s.name, o.name`,
  functions: `SELECT ${OBJECT_COLUMNS} FROM sys.objects AS o JOIN sys.schemas AS s ON s.schema_id = o.schema_id
WHERE o.is_ms_shipped = 0 AND o.type IN ('FN', 'IF', 'TF', 'FS', 'FT') ORDER BY s.name, o.name`,
  synonyms: `SELECT ${OBJECT_COLUMNS}, o.base_object_name AS baseObjectName FROM sys.synonyms AS o
JOIN sys.schemas AS s ON s.schema_id = o.schema_id WHERE o.is_ms_shipped = 0 ORDER BY s.name, o.name`,
  // Fixed database-role schemas (16384..16399) and sys/INFORMATION_SCHEMA/guest are not useful here.
  schemas: `SELECT s.name AS [schema], s.name, s.schema_id AS objectId, 'SCHEMA' AS type FROM sys.schemas AS s
WHERE s.schema_id < 16384 AND s.name NOT IN (N'sys', N'INFORMATION_SCHEMA', N'guest') ORDER BY s.name`,
};

export function mapObject(r: Record<string, unknown>): ExplorerObject {
  const obj: ExplorerObject = {
    schema: str(r.schema),
    name: str(r.name),
    objectId: num(r.objectId),
    type: trimType(r.type),
  };
  if (r.baseObjectName != null) obj.baseObjectName = str(r.baseObjectName);
  return obj;
}

// ---- children ----------------------------------------------------------------------------------

export const COLUMNS_SQL = `
SELECT c.column_id AS columnId, c.name, ${TYPE_NAME_SQL} AS typeName,
  c.max_length AS maxLength, c.precision, c.scale, c.is_nullable AS isNullable, c.is_identity AS isIdentity,
  c.is_computed AS isComputed, c.is_rowguidcol AS isRowGuid, dc.definition AS defaultDefinition,
  CAST(CASE WHEN EXISTS (
    SELECT 1 FROM sys.indexes AS i JOIN sys.index_columns AS ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
    WHERE i.object_id = c.object_id AND i.is_primary_key = 1 AND ic.column_id = c.column_id) THEN 1 ELSE 0 END AS bit) AS isPrimaryKey,
  CAST(CASE WHEN EXISTS (
    SELECT 1 FROM sys.foreign_key_columns AS fkc
    WHERE fkc.parent_object_id = c.object_id AND fkc.parent_column_id = c.column_id) THEN 1 ELSE 0 END AS bit) AS isForeignKey
FROM sys.columns AS c
JOIN sys.types AS t ON t.user_type_id = c.user_type_id
LEFT JOIN sys.default_constraints AS dc ON dc.object_id = c.default_object_id
WHERE c.object_id = @objectId
ORDER BY c.column_id`;

/** Same columns, object resolved by name (explorer:columns, scripts, completion). */
export const COLUMNS_BY_NAME_SQL = COLUMNS_SQL.replace(
  'c.object_id = @objectId',
  'c.object_id = OBJECT_ID(@qualified)',
);

export function mapColumn(r: Record<string, unknown>): ColumnNode {
  return {
    columnId: num(r.columnId),
    name: str(r.name),
    typeName: str(r.typeName),
    maxLength: num(r.maxLength),
    precision: num(r.precision),
    scale: num(r.scale),
    isNullable: bool(r.isNullable),
    isIdentity: bool(r.isIdentity),
    isComputed: bool(r.isComputed),
    isRowGuid: bool(r.isRowGuid),
    defaultDefinition: strOrNull(r.defaultDefinition),
    isPrimaryKey: bool(r.isPrimaryKey),
    isForeignKey: bool(r.isForeignKey),
  };
}

const SEP = `NCHAR(31)`;

export const KEYS_SQL = `
SELECT kc.name, kc.type, NULL AS referencedObject,
  (SELECT STRING_AGG(CAST(c.name AS nvarchar(max)), ${SEP}) WITHIN GROUP (ORDER BY ic.key_ordinal)
   FROM sys.index_columns AS ic JOIN sys.columns AS c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
   WHERE ic.object_id = kc.parent_object_id AND ic.index_id = kc.unique_index_id AND ic.key_ordinal > 0) AS columns,
  CASE kc.type WHEN 'PK' THEN 0 ELSE 1 END AS sortKey
FROM sys.key_constraints AS kc
WHERE kc.parent_object_id = @objectId
UNION ALL
SELECT fk.name, 'F' AS type,
  QUOTENAME(OBJECT_SCHEMA_NAME(fk.referenced_object_id)) + N'.' + QUOTENAME(OBJECT_NAME(fk.referenced_object_id)) AS referencedObject,
  (SELECT STRING_AGG(CAST(c.name AS nvarchar(max)), ${SEP}) WITHIN GROUP (ORDER BY fkc.constraint_column_id)
   FROM sys.foreign_key_columns AS fkc JOIN sys.columns AS c ON c.object_id = fkc.parent_object_id AND c.column_id = fkc.parent_column_id
   WHERE fkc.constraint_object_id = fk.object_id) AS columns,
  2 AS sortKey
FROM sys.foreign_keys AS fk
WHERE fk.parent_object_id = @objectId
ORDER BY sortKey, name`;

export function mapKey(r: Record<string, unknown>): KeyNode {
  const type = trimType(r.type);
  const key: KeyNode = {
    name: str(r.name),
    type: type === 'PK' || type === 'UQ' ? type : 'F',
    columns: splitList(r.columns),
  };
  if (r.referencedObject != null) key.referencedObject = str(r.referencedObject);
  return key;
}

export const INDEXES_SQL = `
SELECT i.name, i.index_id AS indexId, i.type_desc AS typeDesc, i.is_unique AS isUnique, i.is_primary_key AS isPrimaryKey,
  i.is_unique_constraint AS isUniqueConstraint, i.is_disabled AS isDisabled, i.filter_definition AS filterDefinition,
  (SELECT STRING_AGG(CAST(c.name AS nvarchar(max)) + CASE WHEN ic.is_descending_key = 1 THEN NCHAR(30) ELSE N'' END, ${SEP}) WITHIN GROUP (ORDER BY ic.key_ordinal)
   FROM sys.index_columns AS ic JOIN sys.columns AS c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
   WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.key_ordinal > 0) AS keyColumns,
  (SELECT STRING_AGG(CAST(c.name AS nvarchar(max)), ${SEP}) WITHIN GROUP (ORDER BY ic.index_column_id)
   FROM sys.index_columns AS ic JOIN sys.columns AS c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
   WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 1) AS includedColumns
FROM sys.indexes AS i
WHERE i.object_id = @objectId AND i.index_id > 0 AND i.is_hypothetical = 0
ORDER BY CASE WHEN i.is_primary_key = 1 THEN 0 ELSE 1 END, i.index_id`;

/** Key column names carry a trailing NCHAR(30) when descending. */
export function splitKeyColumns(v: unknown): Array<{ name: string; descending: boolean }> {
  return splitList(v).map((c) =>
    c.endsWith('\u001e') ? { name: c.slice(0, -1), descending: true } : { name: c, descending: false },
  );
}

export function mapIndex(r: Record<string, unknown>): IndexNode {
  return {
    name: str(r.name),
    indexId: num(r.indexId),
    typeDesc: str(r.typeDesc).replaceAll('_', ' '),
    isUnique: bool(r.isUnique),
    isPrimaryKey: bool(r.isPrimaryKey),
    isUniqueConstraint: bool(r.isUniqueConstraint),
    isDisabled: bool(r.isDisabled),
    filterDefinition: strOrNull(r.filterDefinition),
    keyColumns: splitKeyColumns(r.keyColumns).map((k) => (k.descending ? `${k.name} DESC` : k.name)),
    includedColumns: splitList(r.includedColumns),
  };
}

export const TRIGGERS_SQL = `
SELECT tr.name, tr.object_id AS objectId, tr.is_disabled AS isDisabled, tr.is_instead_of_trigger AS isInsteadOf,
  (SELECT STRING_AGG(CAST(te.type_desc AS nvarchar(max)), ${SEP}) WITHIN GROUP (ORDER BY te.type) FROM sys.trigger_events AS te
   WHERE te.object_id = tr.object_id) AS events
FROM sys.triggers AS tr
WHERE tr.parent_id = @objectId
ORDER BY tr.name`;

export function mapTrigger(r: Record<string, unknown>): TriggerNode {
  return {
    name: str(r.name),
    objectId: num(r.objectId),
    isDisabled: bool(r.isDisabled),
    isInsteadOf: bool(r.isInsteadOf),
    events: splitList(r.events),
  };
}

export const PARAMETERS_SQL = `
SELECT p.parameter_id AS parameterId, p.name, ${TYPE_NAME_SQL} AS typeName, ${USER_TYPE_SQL} AS userTypeName,
  p.max_length AS maxLength, p.precision, p.scale, p.is_output AS isOutput, p.has_default_value AS hasDefault,
  p.is_readonly AS isReadOnly
FROM sys.parameters AS p
JOIN sys.types AS t ON t.user_type_id = p.user_type_id
WHERE p.object_id = @objectId
ORDER BY p.parameter_id`;

export function mapParameter(r: Record<string, unknown>): ParameterNode {
  return {
    parameterId: num(r.parameterId),
    name: str(r.name),
    typeName: str(r.typeName),
    userTypeName: strOrNull(r.userTypeName),
    maxLength: num(r.maxLength),
    precision: num(r.precision),
    scale: num(r.scale),
    isOutput: bool(r.isOutput),
    hasDefault: bool(r.hasDefault),
    isReadOnly: bool(r.isReadOnly),
  };
}

// ---- search ------------------------------------------------------------------------------------

/**
 * Escapes LIKE wildcards with bracket classes (T-SQL has no default escape char): [ → [[], % → [%],
 * _ → [_]. `]` is literal outside a class. The result matches `text` literally as a substring.
 */
export function escapeLike(text: string): string {
  return text.replace(/[[%_]/g, (c) => `[${c}]`);
}

export function containsPattern(text: string): string {
  return `%${escapeLike(text)}%`;
}

/** @pattern = containsPattern(text), @prefix = escapeLike(text) + '%', @text exact, @limit = limit + 1 (detects truncation). */
export const SEARCH_SQL = `
SELECT TOP (@limit) s.name AS [schema], o.name, o.object_id AS objectId, o.type
FROM sys.objects AS o JOIN sys.schemas AS s ON s.schema_id = o.schema_id
WHERE o.is_ms_shipped = 0 AND o.type IN ('U', 'V', 'P', 'PC', 'X', 'RF', 'FN', 'IF', 'TF', 'FS', 'FT', 'SN')
  AND (o.name LIKE @pattern OR s.name + N'.' + o.name LIKE @pattern)
ORDER BY CASE WHEN o.name = @text OR s.name + N'.' + o.name = @text THEN 0
              WHEN o.name LIKE @prefix THEN 1 ELSE 2 END,
  CASE o.type WHEN 'U' THEN 0 WHEN 'V' THEN 1 WHEN 'SN' THEN 4 WHEN 'FN' THEN 3 WHEN 'IF' THEN 3 WHEN 'TF' THEN 3 ELSE 2 END,
  s.name, o.name`;

export function mapSearchHit(r: Record<string, unknown>): SearchHit | undefined {
  const obj = mapObject(r);
  const category = categoryOf(obj.type);
  return category ? { ...obj, category } : undefined;
}

// ---- completion --------------------------------------------------------------------------------

export const COMPLETION_OBJECTS_SQL = `
SELECT s.name AS [schema], o.name, o.type
FROM sys.objects AS o JOIN sys.schemas AS s ON s.schema_id = o.schema_id
WHERE o.is_ms_shipped = 0 AND o.type IN ('U', 'V', 'P', 'PC', 'X', 'FN', 'IF', 'TF', 'FS', 'FT', 'SN')
ORDER BY s.name, o.name`;

export function buildCompletionItems(
  schemaRows: Record<string, unknown>[],
  objectRows: Record<string, unknown>[],
): CompletionItems {
  const items: CompletionItems = { schemas: [], tables: [], views: [], procedures: [], functions: [], synonyms: [] };
  items.schemas = schemaRows.map((r) => str(r.name));
  for (const r of objectRows) {
    const type = trimType(r.type);
    const ref = { schema: str(r.schema), name: str(r.name) };
    switch (categoryOf(type)) {
      case 'table':
        items.tables.push(ref);
        break;
      case 'view':
        items.views.push(ref);
        break;
      case 'procedure':
        items.procedures.push(ref);
        break;
      case 'function':
        items.functions.push({ ...ref, tableValued: type !== 'FN' && type !== 'FS' });
        break;
      case 'synonym':
        items.synonyms.push(ref);
        break;
    }
  }
  return items;
}
