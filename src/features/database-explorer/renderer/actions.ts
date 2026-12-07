/**
 * Explorer context-menu actions. Generated SQL is only ever opened in a new editable query tab.
 * The single exception is "Select top N rows", which runs its generated read-only SELECT (as SSMS
 * does) through the editor's normal execution path, including the production confirmation.
 * INSERT/UPDATE/EXECUTE/ALTER scripts never run automatically.
 */
import { ipc } from '@shared/ipc/renderer/client';
import { qualifiedName } from '@shared/sql/identifiers';
import {
  scriptAlterFromDefinition,
  scriptExecute,
  scriptInsert,
  scriptSelectTop,
  scriptUpdate,
} from '@shared/sql/scripts';
import type { ObjectRef } from '@shared/sql/types';
import { inspectorRoutine } from '@features/schema-inspector/contracts';
import { openInspector, type InspectorTab, type InspectorTarget } from '@features/schema-inspector/renderer';
import { explorerColumns } from '../contracts';
import { openQueryTab } from './openQuery';
import type { ObjectTarget } from './tree';

export type ScriptKind = 'select' | 'insert' | 'update' | 'execute' | 'alter';

export interface ActionNotice {
  message: string;
}

const refOf = (t: ObjectTarget): ObjectRef => ({ schema: t.object.schema, name: t.object.name });

async function columnsOf(t: ObjectTarget) {
  return ipc.invoke(explorerColumns, {
    profileId: t.profileId,
    database: t.database,
    schema: t.object.schema,
    name: t.object.name,
  });
}

export async function copyText(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
}

export function copyQualifiedName(t: ObjectTarget): Promise<void> {
  return copyText(qualifiedName(t.object.schema, t.object.name));
}

export function newQuery(profileId: string, database: string): void {
  openQueryTab({ profileId, database });
}

export async function selectTop(t: ObjectTarget, n: number): Promise<void> {
  const columns = await columnsOf(t);
  openQueryTab({
    sql: scriptSelectTop(refOf(t), columns, n),
    title: `${t.object.name} top ${n}`,
    profileId: t.profileId,
    database: t.database,
    run: true,
  });
}

/** Opens a generated script in a new tab (never executed). Returns a notice when it can't be generated. */
export async function scriptAs(t: ObjectTarget, kind: ScriptKind): Promise<ActionNotice | undefined> {
  let sql: string;
  if (kind === 'select' || kind === 'insert' || kind === 'update') {
    const columns = await columnsOf(t);
    sql =
      kind === 'select'
        ? scriptSelectTop(refOf(t), columns, 1000)
        : kind === 'insert'
          ? scriptInsert(refOf(t), columns)
          : scriptUpdate(
              refOf(t),
              columns,
              columns.filter((c) => c.isPrimaryKey).map((c) => c.name),
            );
  } else {
    const routine = await ipc.invoke(inspectorRoutine, {
      profileId: t.profileId,
      database: t.database,
      schema: t.object.schema,
      name: t.object.name,
    });
    if (kind === 'execute') {
      sql = scriptExecute(refOf(t), routine.parameters);
    } else {
      if (routine.definition === null) {
        inspect(t, 'definition');
        return { message: 'The definition is unavailable, so no ALTER script was generated.' };
      }
      sql = scriptAlterFromDefinition(routine.definition);
    }
  }
  openQueryTab({
    sql,
    title: `${t.object.name} ${kind.toUpperCase()}`,
    profileId: t.profileId,
    database: t.database,
  });
  return undefined;
}

function inspectorTarget(t: ObjectTarget & { category: InspectorTarget['category'] }): InspectorTarget {
  return {
    profileId: t.profileId,
    database: t.database,
    schema: t.object.schema,
    name: t.object.name,
    category: t.category,
  };
}

export function canInspect(t: ObjectTarget): t is ObjectTarget & { category: InspectorTarget['category'] } {
  return t.category !== 'synonym';
}

export function inspect(t: ObjectTarget, tab?: InspectorTab): void {
  if (canInspect(t)) openInspector(inspectorTarget(t), tab);
}
