/**
 * schema-inspector contracts. Isomorphic: zod + types only (no electron, node, react or main/renderer imports).
 *
 * Reads catalog metadata through database-explorer's cached metadata service (the profile's serial
 * metadata connection). Objects are addressed by schema + name; main resolves them with
 * OBJECT_ID(@qualified) using a bracket-quoted parameter value (never concatenated into SQL).
 */
import { z } from 'zod';
import { defineInvoke, output } from '@shared/ipc/contract';
import type { ColumnMeta, ParamMeta } from '@shared/sql/types';

const objectInput = z.object({
  profileId: z.string().min(1).max(200),
  database: z.string().min(1).max(128),
  schema: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
});

export interface ForeignKeyRef {
  constraint: string;
  /** [schema].[table] */
  referencedObject: string;
  referencedColumn: string;
}

export interface InspectorColumn extends ColumnMeta {
  columnId: number;
  /** Alias type ([schema].[name]) when the column uses a user-defined type; typeName is its base type. */
  userTypeName: string | null;
  isPrimaryKey: boolean;
  foreignKeys: ForeignKeyRef[];
  collation: string | null;
  identitySeed: string | null;
  identityIncrement: string | null;
  defaultName: string | null;
  /** null when not computed, or when the definition isn't visible. */
  computedDefinition: string | null;
  isPersisted: boolean;
  isSparse: boolean;
}

export interface InspectorIndexColumn {
  name: string;
  descending: boolean;
}

export interface InspectorIndex {
  name: string;
  indexId: number;
  typeDesc: string;
  isUnique: boolean;
  isPrimaryKey: boolean;
  isUniqueConstraint: boolean;
  isDisabled: boolean;
  filterDefinition: string | null;
  keyColumns: InspectorIndexColumn[];
  includedColumns: string[];
}

export interface InspectorForeignKey {
  name: string;
  columns: string[];
  /** [schema].[table] */
  referencedObject: string;
  referencedColumns: string[];
  /** NO_ACTION, CASCADE, SET_NULL, SET_DEFAULT */
  onDelete: string;
  onUpdate: string;
  isDisabled: boolean;
  isNotTrusted: boolean;
}

export interface InspectorConstraint {
  name: string;
  type: 'PRIMARY KEY' | 'UNIQUE' | 'CHECK' | 'DEFAULT';
  /** Key columns (PK/UQ) or the column a DEFAULT/column-level CHECK applies to. */
  columns: string[];
  /** CHECK / DEFAULT expression; null for keys or when not visible. */
  definition: string | null;
  isDisabled: boolean;
}

export interface InspectorTrigger {
  name: string;
  isDisabled: boolean;
  isInsteadOf: boolean;
  events: string[];
}

export interface TableDetails {
  schema: string;
  name: string;
  objectId: number;
  /** U or V */
  type: string;
  columns: InspectorColumn[];
  indexes: InspectorIndex[];
  foreignKeys: InspectorForeignKey[];
  constraints: InspectorConstraint[];
  triggers: InspectorTrigger[];
}

export type DefinitionUnavailableReason = 'encrypted' | 'permission' | 'not_found';

export interface RoutineParameter extends ParamMeta {
  parameterId: number;
  direction: 'IN' | 'OUT' | 'INOUT';
  userTypeName: string | null;
  isReadOnly: boolean;
  /** Default expression parsed from the definition (T-SQL modules don't record it in sys.parameters). */
  defaultValue: string | null;
}

export interface RoutineDetails {
  schema: string;
  name: string;
  objectId: number | null;
  /** sys.objects.type (P, FN, IF, TF, V, TR...); '' when not found. */
  type: string;
  definition: string | null;
  definitionUnavailableReason?: DefinitionUnavailableReason;
  parameters: RoutineParameter[];
  /** Scalar functions: formatted return type; table-valued: 'TABLE'; procedures: null. */
  returnType: string | null;
}

export const inspectorTable = defineInvoke('inspector:table', objectInput, output<TableDetails | null>());
export const inspectorRoutine = defineInvoke('inspector:routine', objectInput, output<RoutineDetails>());
