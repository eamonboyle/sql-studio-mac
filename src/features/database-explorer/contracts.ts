/**
 * database-explorer contracts. Isomorphic: zod + types only (no electron, node, react or main/renderer imports).
 *
 * Every channel reads catalog metadata on the profile's serial metadata connection (never a tab's
 * session). Results are cached in main per profile + database + kind until `explorer:refresh` or
 * disconnect. Errors keep the SQL Server number; `permission_denied` marks missing rights.
 */
import { z } from 'zod';
import { defineInvoke, output } from '@shared/ipc/contract';
import type { ColumnMeta, ParamMeta } from '@shared/sql/types';

const profileId = z.string().min(1).max(200);
/** sysname is nvarchar(128). */
const sysname = z.string().min(1).max(128);

export const OBJECT_KINDS = ['tables', 'views', 'procedures', 'functions', 'synonyms', 'schemas'] as const;
export type ObjectKind = (typeof OBJECT_KINDS)[number];

export const CHILD_KINDS = ['columns', 'keys', 'indexes', 'triggers', 'parameters'] as const;
export type ChildKind = (typeof CHILD_KINDS)[number];

/** sys.objects.type, trimmed: U, V, P, PC, FN, IF, TF, FS, FT, SN, TR... */
export type SqlObjectType = string;

export interface DatabaseInfo {
  name: string;
  databaseId: number;
  /** sys.databases.state_desc: ONLINE, OFFLINE, RESTORING, RECOVERING, SUSPECT, EMERGENCY... */
  state: string;
  /** HAS_DBACCESS = 1 and ONLINE: the login can USE it. */
  accessible: boolean;
  isSystem: boolean;
  /** Database snapshot (sys.databases.source_database_id is set). */
  isSnapshot: boolean;
  /** Snapshot source database name, when visible to the login. */
  sourceDatabase?: string;
  isReadOnly: boolean;
  /** SINGLE_USER, RESTRICTED_USER or MULTI_USER. */
  userAccess: string;
  compatibilityLevel?: number;
}

export interface ExplorerObject {
  schema: string;
  name: string;
  objectId: number;
  type: SqlObjectType;
  /** Synonyms only: the (bracketed) target name as stored in sys.synonyms. */
  baseObjectName?: string;
}

export interface ColumnNode extends ColumnMeta {
  columnId: number;
  isPrimaryKey: boolean;
  isForeignKey: boolean;
}

export interface KeyNode {
  name: string;
  /** PK primary key, UQ unique constraint, F foreign key. */
  type: 'PK' | 'UQ' | 'F';
  columns: string[];
  /** Foreign keys: referenced [schema].[name]. */
  referencedObject?: string;
}

export interface IndexNode {
  name: string;
  indexId: number;
  /** CLUSTERED, NONCLUSTERED, HEAP, XML, SPATIAL, CLUSTERED COLUMNSTORE, ... */
  typeDesc: string;
  isUnique: boolean;
  isPrimaryKey: boolean;
  isUniqueConstraint: boolean;
  isDisabled: boolean;
  filterDefinition: string | null;
  keyColumns: string[];
  includedColumns: string[];
}

export interface TriggerNode {
  name: string;
  objectId: number;
  isDisabled: boolean;
  isInsteadOf: boolean;
  /** INSERT, UPDATE, DELETE (DML) or DDL event names. */
  events: string[];
}

export interface ParameterNode extends ParamMeta {
  parameterId: number;
  /** Alias/table type name ([schema].[name]) when user-defined. */
  userTypeName: string | null;
  isReadOnly: boolean;
}

export type ChildrenResult =
  | { kind: 'columns'; items: ColumnNode[] }
  | { kind: 'keys'; items: KeyNode[] }
  | { kind: 'indexes'; items: IndexNode[] }
  | { kind: 'triggers'; items: TriggerNode[] }
  | { kind: 'parameters'; items: ParameterNode[] };

export type ObjectCategory = 'table' | 'view' | 'procedure' | 'function' | 'synonym';

export interface SearchHit extends ExplorerObject {
  category: ObjectCategory;
}

export interface SearchResult {
  hits: SearchHit[];
  /** More objects matched than `limit`. */
  truncated: boolean;
}

export interface CompletionObject {
  schema: string;
  name: string;
}

/** Cheap, cached name-only snapshot for editor autocomplete. Columns are fetched per object via explorer:columns. */
export interface CompletionItems {
  schemas: string[];
  tables: CompletionObject[];
  views: CompletionObject[];
  procedures: CompletionObject[];
  functions: Array<CompletionObject & { tableValued: boolean }>;
  synonyms: CompletionObject[];
}

export const SEARCH_LIMIT_MAX = 200;

const dbScope = z.object({ profileId, database: sysname });

export const explorerDatabases = defineInvoke('explorer:databases', z.object({ profileId }), output<DatabaseInfo[]>());

export const explorerObjects = defineInvoke(
  'explorer:objects',
  dbScope.extend({ kind: z.enum(OBJECT_KINDS) }),
  output<ExplorerObject[]>(),
);

export const explorerChildren = defineInvoke(
  'explorer:children',
  dbScope.extend({ objectId: z.number().int(), kind: z.enum(CHILD_KINDS) }),
  output<ChildrenResult>(),
);

export const explorerSearch = defineInvoke(
  'explorer:search',
  dbScope.extend({
    text: z.string().trim().min(1).max(128),
    limit: z.number().int().min(1).max(SEARCH_LIMIT_MAX).default(SEARCH_LIMIT_MAX),
  }),
  output<SearchResult>(),
);

/** Drops cached metadata for the profile (all databases) or one database. The next request re-queries. */
export const explorerRefresh = defineInvoke(
  'explorer:refresh',
  z.object({ profileId, database: sysname.optional() }),
  output<void>(),
);

export const explorerCompletionItems = defineInvoke('explorer:completionItems', dbScope, output<CompletionItems>());

/** Columns of one table/view by name (cached). Empty when the object doesn't exist or isn't visible. */
export const explorerColumns = defineInvoke(
  'explorer:columns',
  dbScope.extend({ schema: sysname, name: sysname }),
  output<ColumnNode[]>(),
);

export function categoryOf(type: SqlObjectType): ObjectCategory | undefined {
  switch (type.trim()) {
    case 'U':
      return 'table';
    case 'V':
      return 'view';
    case 'P':
    case 'PC':
    case 'X':
    case 'RF':
      return 'procedure';
    case 'FN':
    case 'IF':
    case 'TF':
    case 'FS':
    case 'FT':
      return 'function';
    case 'SN':
      return 'synonym';
    default:
      return undefined;
  }
}
