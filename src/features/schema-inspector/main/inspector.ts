/** Table/view and routine details, cached per profile + database through ExplorerMetadata. */
import type { ExplorerMetadata } from '@features/database-explorer/main';
import { qualifiedName } from '@shared/sql/identifiers';
import type { RoutineDetails, TableDetails } from '../contracts';
import {
  attachForeignKeys,
  CONSTRAINTS_SQL,
  FOREIGN_KEYS_SQL,
  groupForeignKeys,
  INDEXES_SQL,
  mapConstraint,
  mapInspectorColumn,
  mapInspectorIndex,
  mapInspectorTrigger,
  mapRoutineParameter,
  RESOLVE_SQL,
  returnTypeOf,
  ROUTINE_PARAMETERS_SQL,
  ROUTINE_SQL,
  TABLE_COLUMNS_SQL,
  TRIGGERS_SQL,
} from './catalog';
import { parseParameterDefaults } from './params';

interface ResolvedRow {
  objectId: number;
  type: string;
  schema: string;
  name: string;
}

/** Columns, indexes, foreign keys, constraints and triggers of a table or view; null when not found/visible. */
export function loadTable(
  meta: ExplorerMetadata,
  profileId: string,
  database: string,
  schema: string,
  name: string,
): Promise<TableDetails | null> {
  const qualified = qualifiedName(schema, name);
  return meta.cached(profileId, database, `inspector:table:${qualified}`, async () => {
    const [obj] = await meta.query<ResolvedRow>(profileId, database, RESOLVE_SQL, { qualified });
    const type = obj?.type.trim();
    if (!obj || (type !== 'U' && type !== 'V')) return null;
    const params = { objectId: obj.objectId };
    const columns = (await meta.query(profileId, database, TABLE_COLUMNS_SQL, params)).map(mapInspectorColumn);
    const foreignKeys = groupForeignKeys(await meta.query(profileId, database, FOREIGN_KEYS_SQL, params));
    attachForeignKeys(columns, foreignKeys);
    const indexes = (await meta.query(profileId, database, INDEXES_SQL, params)).map(mapInspectorIndex);
    const constraints = (await meta.query(profileId, database, CONSTRAINTS_SQL, params)).map(mapConstraint);
    const triggers = (await meta.query(profileId, database, TRIGGERS_SQL, params)).map(mapInspectorTrigger);
    return {
      schema: obj.schema,
      name: obj.name,
      objectId: obj.objectId,
      type,
      columns,
      indexes,
      foreignKeys,
      constraints,
      triggers,
    };
  });
}

interface RoutineRow extends ResolvedRow {
  definition: string | null;
  isEncrypted: number | null;
}

/**
 * Definition + parameters of a procedure, function, view or trigger. The definition is never
 * invented: NULL with IsEncrypted=1 → 'encrypted'; otherwise NULL → 'permission' (VIEW DEFINITION);
 * an object the login can't see at all → 'not_found'.
 */
export function loadRoutine(
  meta: ExplorerMetadata,
  profileId: string,
  database: string,
  schema: string,
  name: string,
): Promise<RoutineDetails> {
  const qualified = qualifiedName(schema, name);
  return meta.cached(profileId, database, `inspector:routine:${qualified}`, async (): Promise<RoutineDetails> => {
    const [obj] = await meta.query<RoutineRow>(profileId, database, ROUTINE_SQL, { qualified });
    if (!obj) {
      return {
        schema,
        name,
        objectId: null,
        type: '',
        definition: null,
        definitionUnavailableReason: 'not_found',
        parameters: [],
        returnType: null,
      };
    }
    const type = obj.type.trim();
    const definition = obj.definition ?? null;
    const defaults = definition ? parseParameterDefaults(definition) : new Map<string, string>();
    const all = (await meta.query(profileId, database, ROUTINE_PARAMETERS_SQL, { objectId: obj.objectId })).map((r) =>
      mapRoutineParameter(r, defaults),
    );
    const details: RoutineDetails = {
      schema: obj.schema,
      name: obj.name,
      objectId: obj.objectId,
      type,
      definition,
      parameters: all.filter((p) => p.parameterId > 0),
      returnType: returnTypeOf(
        type,
        all.find((p) => p.parameterId === 0),
      ),
    };
    if (definition === null) details.definitionUnavailableReason = obj.isEncrypted === 1 ? 'encrypted' : 'permission';
    return details;
  });
}
