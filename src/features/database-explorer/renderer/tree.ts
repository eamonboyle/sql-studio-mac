/**
 * Explorer tree model (pure): node ids, load requests and flattening of the visible tree into
 * rows for one connected profile. The UI virtualises the returned rows; nothing here touches the DOM.
 *
 *   Databases
 *     System databases → master, model, msdb, tempdb
 *     <db> → Tables | Views | Stored procedures | Functions | Synonyms → objects
 *       table/view → Columns | Keys | Indexes | Triggers;  procedure/function → Parameters
 */
import type { AppError } from '@shared/types';
import {
  categoryOf,
  type ChildKind,
  type ChildrenResult,
  type ColumnNode,
  type DatabaseInfo,
  type ExplorerObject,
  type IndexNode,
  type KeyNode,
  type ObjectCategory,
  type ParameterNode,
  type SearchResult,
  type TriggerNode,
} from '../contracts';
import { formatSqlType } from '@shared/sql/scripts';

export type FolderKind = 'tables' | 'views' | 'procedures' | 'functions' | 'synonyms';

export const FOLDERS: ReadonlyArray<{ kind: FolderKind; label: string; empty: string }> = [
  { kind: 'tables', label: 'Tables', empty: 'No tables' },
  { kind: 'views', label: 'Views', empty: 'No views' },
  { kind: 'procedures', label: 'Stored procedures', empty: 'No stored procedures' },
  { kind: 'functions', label: 'Functions', empty: 'No functions' },
  { kind: 'synonyms', label: 'Synonyms', empty: 'No synonyms' },
];

export const CHILD_FOLDERS: Record<
  'table' | 'view' | 'procedure' | 'function',
  ReadonlyArray<{ kind: ChildKind; label: string }>
> = {
  table: [
    { kind: 'columns', label: 'Columns' },
    { kind: 'keys', label: 'Keys' },
    { kind: 'indexes', label: 'Indexes' },
    { kind: 'triggers', label: 'Triggers' },
  ],
  view: [
    { kind: 'columns', label: 'Columns' },
    { kind: 'indexes', label: 'Indexes' },
    { kind: 'triggers', label: 'Triggers' },
  ],
  procedure: [{ kind: 'parameters', label: 'Parameters' }],
  function: [{ kind: 'parameters', label: 'Parameters' }],
};

// ---- load requests -------------------------------------------------------------------------------

export type LoadRequest =
  | { type: 'databases'; profileId: string }
  | { type: 'objects'; profileId: string; database: string; kind: FolderKind }
  | { type: 'children'; profileId: string; database: string; objectId: number; kind: ChildKind }
  | { type: 'search'; profileId: string; database: string; text: string };

const SEP = '\u001f';

export function loadKey(r: LoadRequest): string {
  switch (r.type) {
    case 'databases':
      return [r.profileId, 'databases'].join(SEP);
    case 'objects':
      return [r.profileId, r.database, 'objects', r.kind].join(SEP);
    case 'children':
      return [r.profileId, r.database, 'children', r.objectId, r.kind].join(SEP);
    case 'search':
      return [r.profileId, r.database, 'search', r.text].join(SEP);
  }
}

/** True when the load key belongs to the profile (and database, when given). */
export function loadKeyInScope(key: string, profileId: string, database?: string): boolean {
  const parts = key.split(SEP);
  if (parts[0] !== profileId) return false;
  return database === undefined || (parts[1] === database && parts[2] !== undefined);
}

export type LoadState<T = unknown> =
  { status: 'loading'; data?: T } | { status: 'loaded'; data: T } | { status: 'error'; error: AppError; data?: T };

export interface TreeData {
  loads: Readonly<Record<string, LoadState | undefined>>;
  expanded: Readonly<Record<string, boolean | undefined>>;
  /** Effective (debounced) filter text per database scope key (see scopeKey). */
  filters: Readonly<Record<string, string | undefined>>;
}

export function scopeKey(profileId: string, database: string): string {
  return `${profileId}${SEP}${database}`;
}

// ---- node ids ------------------------------------------------------------------------------------

const enc = encodeURIComponent;

export const nodeId = {
  databases: (p: string) => `${enc(p)}/dbs`,
  systemDatabases: (p: string) => `${enc(p)}/sysdbs`,
  databaseSnapshots: (p: string) => `${enc(p)}/snapdbs`,
  database: (p: string, db: string) => `${enc(p)}/db/${enc(db)}`,
  folder: (p: string, db: string, kind: FolderKind) => `${nodeId.database(p, db)}/f/${kind}`,
  object: (p: string, db: string, objectId: number, viaSearch = false) =>
    `${nodeId.database(p, db)}/${viaSearch ? 's' : 'o'}/${objectId}`,
};

/** Nodes expanded until the user collapses them. */
function defaultExpanded(id: string): boolean {
  return id.endsWith('/dbs');
}

export function isExpanded(data: TreeData, id: string): boolean {
  return data.expanded[id] ?? defaultExpanded(id);
}

// ---- rows ----------------------------------------------------------------------------------------

export type IconKind =
  | 'folder'
  | 'database'
  | 'table'
  | 'view'
  | 'procedure'
  | 'function'
  | 'synonym'
  | 'column'
  | 'key'
  | 'index'
  | 'trigger'
  | 'parameter';

export interface ObjectTarget {
  profileId: string;
  database: string;
  object: ExplorerObject;
  category: ObjectCategory;
}

export type NodeRef =
  | { type: 'databases'; profileId: string }
  | { type: 'system-databases'; profileId: string }
  | { type: 'database-snapshots'; profileId: string }
  | { type: 'database'; profileId: string; database: DatabaseInfo }
  | { type: 'folder'; profileId: string; database: string; kind: FolderKind }
  | ({ type: 'object' } & ObjectTarget)
  | ({ type: 'child-folder'; kind: ChildKind } & ObjectTarget)
  | ({ type: 'leaf'; kind: ChildKind; name: string } & ObjectTarget)
  | { type: 'status'; status: 'loading' | 'error' | 'empty' | 'truncated'; request?: LoadRequest; error?: AppError };

export interface TreeRow {
  id: string;
  /** 0 = directly under the connection row. */
  depth: number;
  ref: NodeRef;
  label: string;
  /** Muted prefix shown before the label (schema). */
  prefix?: string;
  /** Muted trailing detail (column type, index kind...). */
  detail?: string;
  icon?: IconKind;
  expandable: boolean;
  expanded: boolean;
  /** Loaded child count for folders. */
  count?: number;
  /** Primary-key column/PK constraint: key icon is tinted. */
  emphasis?: boolean;
  /** Inaccessible database: muted + lock. */
  locked?: string;
  /** Database scope, for filter + actions. */
  database?: string;
}

export interface BuildResult {
  rows: TreeRow[];
  /** Expanded nodes whose data isn't loaded or loading yet. */
  missing: LoadRequest[];
}

function lockReason(db: DatabaseInfo): string | undefined {
  if (db.state !== 'ONLINE') return `${db.name} is ${db.state.toLowerCase()}, so it can't be browsed.`;
  if (!db.accessible) return `You don't have access to ${db.name}.`;
  return undefined;
}

export function columnDetail(c: ColumnNode): string {
  const parts: string[] = [];
  if (c.isPrimaryKey) parts.push('PK');
  if (c.isForeignKey) parts.push('FK');
  parts.push(c.isComputed ? 'computed' : formatSqlType(c));
  parts.push(c.isNullable ? 'null' : 'not null');
  return parts.join(', ');
}

function keyDetail(k: KeyNode): string {
  if (k.type === 'F') return `references ${k.referencedObject ?? ''}`;
  return `${k.type === 'PK' ? 'Primary key' : 'Unique'} (${k.columns.join(', ')})`;
}

function indexDetail(i: IndexNode): string {
  const parts = [i.isUnique ? 'Unique' : 'Non-unique', i.typeDesc.toLowerCase()];
  if (i.filterDefinition) parts.push('filtered');
  if (i.isDisabled) parts.push('disabled');
  return parts.join(', ');
}

function triggerDetail(t: TriggerNode): string {
  const when = t.isInsteadOf ? 'Instead of' : 'After';
  return `${when} ${t.events.join(', ')}${t.isDisabled ? ', disabled' : ''}`;
}

function parameterDetail(p: ParameterNode): string {
  const type = p.userTypeName ?? formatSqlType(p);
  const parts = [type, p.isOutput ? 'output' : 'input'];
  if (p.isReadOnly) parts.push('readonly');
  return parts.join(', ');
}

/** Flattens the visible tree of one connected profile. */
export function buildRows(profileId: string, data: TreeData): BuildResult {
  const rows: TreeRow[] = [];
  const missing: LoadRequest[] = [];

  /** Pushes status rows for a load and returns its data when available. */
  const resolve = <T>(request: LoadRequest, depth: number, parentId: string): T | undefined => {
    const state = data.loads[loadKey(request)] as LoadState<T> | undefined;
    if (!state) missing.push(request);
    if (!state || (state.status === 'loading' && state.data === undefined)) {
      rows.push({
        id: `${parentId}/~loading`,
        depth,
        ref: { type: 'status', status: 'loading', request },
        label: 'Loading…',
        expandable: false,
        expanded: false,
      });
      return undefined;
    }
    if (state.status === 'error') {
      rows.push({
        id: `${parentId}/~error`,
        depth,
        ref: { type: 'status', status: 'error', request, error: state.error },
        label: state.error.message,
        expandable: false,
        expanded: false,
      });
      return undefined;
    }
    return state.data;
  };
  const empty = (parentId: string, depth: number, label: string) =>
    rows.push({
      id: `${parentId}/~empty`,
      depth,
      ref: { type: 'status', status: 'empty' },
      label,
      expandable: false,
      expanded: false,
    });

  const pushObject = (target: ObjectTarget, depth: number, viaSearch: boolean) => {
    const { database, object, category } = target;
    const id = nodeId.object(profileId, database, object.objectId, viaSearch);
    const folders = category === 'synonym' ? [] : CHILD_FOLDERS[category];
    const expanded = folders.length > 0 && isExpanded(data, id);
    rows.push({
      id,
      depth,
      ref: { type: 'object', ...target },
      label: object.name,
      prefix: object.schema,
      detail: category === 'synonym' && object.baseObjectName ? `points to ${object.baseObjectName}` : undefined,
      icon: category,
      expandable: folders.length > 0,
      expanded,
      database,
    });
    if (!expanded) return;
    for (const f of folders) {
      const folderId = `${id}/c/${f.kind}`;
      const request: LoadRequest = { type: 'children', profileId, database, objectId: object.objectId, kind: f.kind };
      const state = data.loads[loadKey(request)] as LoadState<ChildrenResult> | undefined;
      const open = isExpanded(data, folderId);
      rows.push({
        id: folderId,
        depth: depth + 1,
        ref: { type: 'child-folder', kind: f.kind, ...target },
        label: f.label,
        icon: 'folder',
        expandable: true,
        expanded: open,
        count: state?.data ? state.data.items.length : undefined,
        database,
      });
      if (!open) continue;
      const result = resolve<ChildrenResult>(request, depth + 2, folderId);
      if (!result) continue;
      if (result.items.length === 0) empty(folderId, depth + 2, `No ${f.label.toLowerCase()}`);
      result.items.forEach((item, i) => {
        const leaf = (name: string, icon: IconKind, detail: string, emphasis = false) =>
          rows.push({
            id: `${folderId}/${i}`,
            depth: depth + 2,
            ref: { type: 'leaf', kind: f.kind, name, ...target },
            label: name,
            detail,
            icon,
            emphasis,
            expandable: false,
            expanded: false,
            database,
          });
        switch (result.kind) {
          case 'columns': {
            const c = item as ColumnNode;
            leaf(c.name, c.isPrimaryKey ? 'key' : 'column', columnDetail(c), c.isPrimaryKey);
            break;
          }
          case 'keys': {
            const k = item as KeyNode;
            leaf(k.name, 'key', keyDetail(k), k.type === 'PK');
            break;
          }
          case 'indexes': {
            const ix = item as IndexNode;
            leaf(ix.name, 'index', indexDetail(ix));
            break;
          }
          case 'triggers': {
            const t = item as TriggerNode;
            leaf(t.name, 'trigger', triggerDetail(t));
            break;
          }
          case 'parameters': {
            const p = item as ParameterNode;
            leaf(p.parameterId === 0 ? 'Returns' : p.name, 'parameter', parameterDetail(p));
            break;
          }
        }
      });
    }
  };

  const pushDatabase = (db: DatabaseInfo, depth: number) => {
    const id = nodeId.database(profileId, db.name);
    const locked = lockReason(db);
    const expanded = !locked && isExpanded(data, id);
    rows.push({
      id,
      depth,
      ref: { type: 'database', profileId, database: db },
      label: db.name,
      detail: db.isSnapshot && db.sourceDatabase ? `of ${db.sourceDatabase}` : undefined,
      icon: 'database',
      expandable: !locked,
      expanded,
      locked,
      database: db.name,
    });
    if (!expanded) return;
    const filter = data.filters[scopeKey(profileId, db.name)]?.trim();
    if (filter) {
      const request: LoadRequest = { type: 'search', profileId, database: db.name, text: filter };
      const result = resolve<SearchResult>(request, depth + 1, `${id}/search`);
      if (!result) return;
      if (result.hits.length === 0) empty(`${id}/search`, depth + 1, `No objects match “${filter}”`);
      for (const hit of result.hits) {
        pushObject({ profileId, database: db.name, object: hit, category: hit.category }, depth + 1, true);
      }
      if (result.truncated) {
        rows.push({
          id: `${id}/search/~truncated`,
          depth: depth + 1,
          ref: { type: 'status', status: 'truncated' },
          label: `Showing the first ${result.hits.length} matches`,
          expandable: false,
          expanded: false,
        });
      }
      return;
    }
    for (const f of FOLDERS) {
      const folderId = nodeId.folder(profileId, db.name, f.kind);
      const request: LoadRequest = { type: 'objects', profileId, database: db.name, kind: f.kind };
      const state = data.loads[loadKey(request)] as LoadState<ExplorerObject[]> | undefined;
      const open = isExpanded(data, folderId);
      rows.push({
        id: folderId,
        depth: depth + 1,
        ref: { type: 'folder', profileId, database: db.name, kind: f.kind },
        label: f.label,
        icon: 'folder',
        expandable: true,
        expanded: open,
        count: state?.data?.length,
        database: db.name,
      });
      if (!open) continue;
      const objects = resolve<ExplorerObject[]>(request, depth + 2, folderId);
      if (!objects) continue;
      if (objects.length === 0) empty(folderId, depth + 2, f.empty);
      for (const object of objects) {
        const category = categoryOf(object.type);
        if (category) pushObject({ profileId, database: db.name, object, category }, depth + 2, false);
      }
    }
  };

  const dbsId = nodeId.databases(profileId);
  const dbsOpen = isExpanded(data, dbsId);
  const dbRequest: LoadRequest = { type: 'databases', profileId };
  const dbState = data.loads[loadKey(dbRequest)] as LoadState<DatabaseInfo[]> | undefined;
  rows.push({
    id: dbsId,
    depth: 0,
    ref: { type: 'databases', profileId },
    label: 'Databases',
    icon: 'folder',
    expandable: true,
    expanded: dbsOpen,
    count: dbState?.data?.filter((d) => !d.isSnapshot).length,
  });
  if (!dbsOpen) return { rows, missing };
  const dbs = resolve<DatabaseInfo[]>(dbRequest, 1, dbsId);
  if (!dbs) return { rows, missing };
  // SSMS layout: System databases and Database snapshots folders (collapsed), then user databases.
  const groups: Array<{ id: string; ref: NodeRef; label: string; members: DatabaseInfo[] }> = [
    {
      id: nodeId.systemDatabases(profileId),
      ref: { type: 'system-databases', profileId },
      label: 'System databases',
      members: dbs.filter((d) => d.isSystem && !d.isSnapshot),
    },
    {
      id: nodeId.databaseSnapshots(profileId),
      ref: { type: 'database-snapshots', profileId },
      label: 'Database snapshots',
      members: dbs.filter((d) => d.isSnapshot),
    },
  ];
  for (const group of groups) {
    if (group.members.length === 0) continue;
    const open = isExpanded(data, group.id);
    rows.push({
      id: group.id,
      depth: 1,
      ref: group.ref,
      label: group.label,
      icon: 'folder',
      expandable: true,
      expanded: open,
      count: group.members.length,
    });
    if (open) for (const db of group.members) pushDatabase(db, 2);
  }
  for (const db of dbs) if (!db.isSystem && !db.isSnapshot) pushDatabase(db, 1);
  return { rows, missing };
}

/** Index of the nearest row above `index` with a smaller depth (the parent), or -1. */
export function parentIndex(rows: readonly TreeRow[], index: number): number {
  const depth = rows[index]?.depth ?? 0;
  for (let i = index - 1; i >= 0; i--) if (rows[i]!.depth < depth) return i;
  return -1;
}
