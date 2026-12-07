/** Minimal isomorphic metadata shapes consumed by the script generators; populated from sys catalog views. */

export interface ObjectRef {
  database?: string;
  schema: string;
  name: string;
}

export interface ColumnMeta {
  name: string;
  /** sys.types name, e.g. 'nvarchar', 'decimal'. */
  typeName: string;
  /** sys.columns.max_length: BYTES (nvarchar/nchar are 2 bytes per char); -1 = max. */
  maxLength: number;
  precision: number;
  scale: number;
  isNullable: boolean;
  isIdentity: boolean;
  isComputed: boolean;
  isRowGuid?: boolean;
  defaultDefinition?: string | null;
}

export interface ParamMeta {
  /** Including the leading '@'. */
  name: string;
  typeName: string;
  maxLength: number;
  precision: number;
  scale: number;
  isOutput: boolean;
  hasDefault: boolean;
}
