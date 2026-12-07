import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Check,
  CircleAlert,
  Copy,
  Eye,
  Key,
  Link,
  Loader2,
  Lock,
  SquareArrowOutUpRight,
  SquareFunction,
  Table2,
  Workflow,
  X,
} from 'lucide-react';
import { qualifiedName } from '@shared/sql/identifiers';
import { formatSqlType } from '@shared/sql/scripts';
import { Button, Tabs, TabsList, TabsTrigger, Tooltip, cn } from '@shared/ui';
import { openQueryTab } from '@features/query-editor/renderer';
import type {
  InspectorColumn,
  InspectorConstraint,
  InspectorForeignKey,
  InspectorIndex,
  InspectorTrigger,
  RoutineDetails,
  RoutineParameter,
  TableDetails,
} from '../contracts';
import { DefinitionEditor } from './DefinitionEditor';
import { Grid, None, type GridColumn } from './grid';
import {
  TABS,
  useInspectorStore,
  type InspectorCategory,
  type InspectorTab,
  type InspectorTarget,
} from './inspectorStore';

const CATEGORY: Record<InspectorCategory, { label: string; icon: typeof Table2 }> = {
  table: { label: 'Table', icon: Table2 },
  view: { label: 'View', icon: Eye },
  procedure: { label: 'Stored procedure', icon: Workflow },
  function: { label: 'Function', icon: SquareFunction },
};

/**
 * Schema inspector, docked beside the editor/results by the workspace layout: columns/indexes/keys/
 * constraints/triggers or definition/parameters. Renders nothing while closed.
 */
export function InspectorPanel() {
  const target = useInspectorStore((s) => s.target);
  const tab = useInspectorStore((s) => s.tab);
  const openCount = useInspectorStore((s) => s.openCount);
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!target) return;
    if (!panelRef.current?.contains(document.activeElement)) {
      restoreFocus.current = document.activeElement as HTMLElement | null;
    }
    panelRef.current?.focus();
  }, [openCount, target]);

  if (!target) return null;
  const close = () => {
    useInspectorStore.getState().close();
    const back = restoreFocus.current;
    if (back?.isConnected) back.focus();
  };

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      role="complementary"
      aria-label={`Inspector: ${target.schema}.${target.name}`}
      data-testid="schema-inspector"
      data-category={target.category}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.preventDefault();
          close();
        }
      }}
      className="flex h-full min-w-0 flex-col bg-surface outline-none"
    >
      <Header target={target} tab={tab} onClose={close} />
      <Tabs value={tab} onValueChange={(v) => useInspectorStore.getState().setTab(v as InspectorTab)}>
        <div className="flex h-8 shrink-0 items-stretch border-b border-subtle pl-3">
          <TabsList aria-label="Inspector views">
            {TABS[target.category].map((t) => (
              <TabsTrigger key={t.id} value={t.id} data-testid={`inspector-tab-${t.id}`}>
                {t.label}
                <TabCount tab={t.id} />
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
      </Tabs>
      <div className="min-h-0 flex-1 overflow-auto" data-testid="inspector-content">
        <Body target={target} tab={tab} />
      </div>
    </div>
  );
}

function Header({ target, tab, onClose }: { target: InspectorTarget; tab: InspectorTab; onClose: () => void }) {
  const routine = useInspectorStore((s) => s.routine);
  const { icon: Icon, label } = CATEGORY[target.category];
  const definition = routine?.status === 'loaded' ? routine.data.definition : null;
  const [copied, setCopied] = useState(false);

  return (
    <div className="flex h-(--tabstrip-height) shrink-0 items-center gap-2 border-b border-subtle pr-1.5 pl-3">
      <Icon size={14} strokeWidth={1.75} className="shrink-0 text-tertiary" aria-hidden />
      <h2 className="min-w-0 truncate text-sm font-medium" data-testid="inspector-title">
        <span className="text-secondary">{target.schema}.</span>
        <span className="text-primary">{target.name}</span>
      </h2>
      {/* The object name wins; the kind and database give way first. */}
      <span className="min-w-0 shrink-[100] truncate text-xs text-tertiary" title={`${label} in ${target.database}`}>
        {label} in {target.database}
      </span>
      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        {tab === 'definition' && definition !== null ? (
          <>
            <Button
              variant="ghost"
              size="md"
              onClick={() => {
                void navigator.clipboard.writeText(definition).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                });
              }}
            >
              {copied ? <Check size={14} strokeWidth={1.75} /> : <Copy size={14} strokeWidth={1.75} />}
              {copied ? 'Copied' : 'Copy'}
            </Button>
            <Button
              variant="ghost"
              size="md"
              onClick={() =>
                openQueryTab({
                  sql: definition,
                  title: target.name,
                  profileId: target.profileId,
                  database: target.database,
                })
              }
            >
              <SquareArrowOutUpRight size={14} strokeWidth={1.75} />
              Open in editor
            </Button>
          </>
        ) : null}
        <Tooltip label="Close" shortcut="Escape">
          <Button variant="ghost" size="icon" aria-label="Close inspector" onClick={onClose}>
            <X size={14} strokeWidth={1.75} />
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}

function TabCount({ tab }: { tab: InspectorTab }) {
  const table = useInspectorStore((s) => s.table);
  const routine = useInspectorStore((s) => s.routine);
  let n: number | undefined;
  if (table?.status === 'loaded' && table.data) {
    const t = table.data;
    if (tab === 'columns') n = t.columns.length;
    else if (tab === 'indexes') n = t.indexes.length;
    else if (tab === 'foreignKeys') n = t.foreignKeys.length;
    else if (tab === 'constraints') n = t.constraints.length;
    else if (tab === 'triggers') n = t.triggers.length;
  }
  if (tab === 'parameters' && routine?.status === 'loaded') n = routine.data.parameters.length;
  return n === undefined ? null : <span className="text-xs text-tertiary tabular-nums">{n}</span>;
}

function Status({ children, icon }: { children: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex items-start gap-2 px-3 py-3 text-sm text-secondary" data-testid="inspector-status">
      {icon}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function Loading() {
  return (
    <Status icon={<Loader2 size={14} strokeWidth={1.75} className="mt-px shrink-0 animate-spin text-tertiary" />}>
      Loading…
    </Status>
  );
}

function Failure({ message }: { message: string }) {
  return (
    <Status icon={<CircleAlert size={14} strokeWidth={1.75} className="mt-px shrink-0 text-error" />}>
      <p className="text-primary">{message}</p>
      <Button className="mt-2" onClick={() => useInspectorStore.getState().reload()}>
        Retry
      </Button>
    </Status>
  );
}

function Body({ target, tab }: { target: InspectorTarget; tab: InspectorTab }) {
  const table = useInspectorStore((s) => s.table);
  const routine = useInspectorStore((s) => s.routine);
  const qualified = qualifiedName(target.schema, target.name);

  if (tab === 'definition' || tab === 'parameters') {
    if (!routine || routine.status === 'loading') return <Loading />;
    if (routine.status === 'error') return <Failure message={routine.error.message} />;
    return tab === 'definition' ? (
      <DefinitionTab details={routine.data} qualified={qualified} />
    ) : (
      <ParametersTab details={routine.data} />
    );
  }
  if (!table || table.status === 'loading') return <Loading />;
  if (table.status === 'error') return <Failure message={table.error.message} />;
  if (!table.data) {
    return (
      <Status icon={<Lock size={14} strokeWidth={1.75} className="mt-px shrink-0 text-tertiary" />}>
        {qualified} doesn't exist, or you don't have permission to see it.
      </Status>
    );
  }
  const t: TableDetails = table.data;
  switch (tab) {
    case 'indexes':
      return (
        <Grid
          testId="inspector-indexes"
          columns={INDEX_COLUMNS}
          rows={t.indexes}
          rowKey={(r) => r.name}
          empty="No indexes."
          minWidth={440}
        />
      );
    case 'foreignKeys':
      return (
        <Grid
          testId="inspector-foreign-keys"
          columns={FK_COLUMNS}
          rows={t.foreignKeys}
          rowKey={(r) => r.name}
          empty="No foreign keys."
        />
      );
    case 'constraints':
      return (
        <Grid
          testId="inspector-constraints"
          columns={CONSTRAINT_COLUMNS}
          rows={t.constraints}
          rowKey={(r) => r.name}
          empty="No constraints."
        />
      );
    case 'triggers':
      return (
        <Grid
          testId="inspector-triggers"
          columns={TRIGGER_COLUMNS}
          rows={t.triggers}
          rowKey={(r) => r.name}
          empty="No triggers."
        />
      );
    default:
      return (
        <Grid
          testId="inspector-columns"
          columns={columnColumns(t.columns)}
          rows={t.columns}
          rowKey={(r) => r.name}
          empty="No columns."
          minWidth={400}
        />
      );
  }
}

export function unavailableMessage(details: RoutineDetails, qualified: string): string {
  switch (details.definitionUnavailableReason) {
    case 'encrypted':
      return `The definition of ${qualified} is encrypted, so SQL Server can't return it.`;
    case 'permission':
      return `You don't have VIEW DEFINITION permission on ${qualified}, so SQL Server returned no definition.`;
    default:
      return `${qualified} doesn't exist, or you don't have permission to see it.`;
  }
}

function DefinitionTab({ details, qualified }: { details: RoutineDetails; qualified: string }) {
  if (details.definition === null) {
    return (
      <Status icon={<Lock size={14} strokeWidth={1.75} className="mt-px shrink-0 text-tertiary" />}>
        <p
          className="text-primary"
          data-testid="inspector-definition-unavailable"
          data-reason={details.definitionUnavailableReason}
        >
          {unavailableMessage(details, qualified)}
        </p>
        {details.parameters.length > 0 ? (
          <p className="mt-1 text-secondary">Its parameters are still listed under Parameters.</p>
        ) : null}
      </Status>
    );
  }
  return <DefinitionEditor value={details.definition} />;
}

function ParametersTab({ details }: { details: RoutineDetails }) {
  return (
    <>
      {details.returnType ? (
        <div className="flex h-7 items-center gap-2 border-b border-subtle px-3 text-sm">
          <span className="text-secondary">Returns</span>
          <span className="font-mono text-xs text-primary">{details.returnType}</span>
        </div>
      ) : null}
      <Grid
        testId="inspector-parameters"
        columns={PARAM_COLUMNS}
        rows={details.parameters}
        rowKey={(r) => r.name}
        empty="No parameters."
      />
    </>
  );
}

// ---- column definitions ------------------------------------------------------------------------

const CHAR_TYPES = new Set(['char', 'varchar', 'nchar', 'nvarchar', 'binary', 'varbinary']);
const NUMERIC_TYPES = new Set(['decimal', 'numeric']);
const SCALE_TYPES = new Set(['datetime2', 'time', 'datetimeoffset']);

export function maxLengthText(c: { typeName: string; maxLength: number }): string | undefined {
  const t = c.typeName.toLowerCase();
  if (!CHAR_TYPES.has(t)) return undefined;
  if (c.maxLength === -1) return 'max';
  return String(t.startsWith('n') ? c.maxLength / 2 : c.maxLength);
}

export function precisionScaleText(c: { typeName: string; precision: number; scale: number }): string | undefined {
  const t = c.typeName.toLowerCase();
  if (NUMERIC_TYPES.has(t)) return `${c.precision}, ${c.scale}`;
  if (SCALE_TYPES.has(t)) return `scale ${c.scale}`;
  return undefined;
}

const typeText = (c: InspectorColumn | RoutineParameter) =>
  c.userTypeName ? `${c.userTypeName} (${formatSqlType(c)})` : formatSqlType(c);

const fkTooltip = (c: InspectorColumn) =>
  c.foreignKeys.map((f) => `${f.referencedObject}.${f.referencedColumn} (${f.constraint})`).join('\n');

const keyLabel = (c: InspectorColumn) =>
  [c.isPrimaryKey ? 'Primary key' : null, c.foreignKeys.length > 0 ? `References ${fkTooltip(c)}` : null]
    .filter(Boolean)
    .join('\n');

const COLUMN_COLUMNS: ReadonlyArray<GridColumn<InspectorColumn>> = [
  {
    key: 'name',
    label: 'Name',
    width: '24%',
    title: (c) => c.name,
    cell: (c) => <span className={cn('text-primary', c.isPrimaryKey && 'font-medium')}>{c.name}</span>,
  },
  // The type text already carries length, precision and scale (varchar(20), decimal(12,2)).
  { key: 'type', label: 'Type', width: 128, mono: true, title: typeText, cell: typeText },
  {
    key: 'null',
    label: 'Null',
    width: 40,
    align: 'center',
    cell: (c) =>
      c.isNullable ? (
        <Check size={14} strokeWidth={1.75} className="inline text-secondary" aria-label="Nullable" />
      ) : null,
  },
  {
    key: 'key',
    label: 'Key',
    width: 44,
    align: 'center',
    title: (c) => keyLabel(c) || undefined,
    cell: (c) => (
      <span className="inline-flex items-center gap-1 align-middle">
        {c.isPrimaryKey ? <Key size={14} strokeWidth={1.75} className="text-warning" aria-label="Primary key" /> : null}
        {c.foreignKeys.length > 0 ? (
          <Tooltip label={<span className="whitespace-pre font-mono text-xs">{fkTooltip(c)}</span>} side="left">
            <span className="inline-flex" aria-label={`References ${fkTooltip(c)}`} data-testid="inspector-fk-ref">
              <Link size={14} strokeWidth={1.75} className="text-accent" />
            </span>
          </Tooltip>
        ) : null}
      </span>
    ),
  },
  {
    key: 'identity',
    label: 'Identity',
    width: 60,
    mono: true,
    title: (c) => (c.isIdentity ? `Seed ${c.identitySeed ?? '?'}, increment ${c.identityIncrement ?? '?'}` : undefined),
    cell: (c) => (c.isIdentity ? `${c.identitySeed ?? '?'}, ${c.identityIncrement ?? '?'}` : null),
  },
  {
    // A column has a default or a computed definition, never both, so they share one column.
    key: 'default',
    label: 'Default or computed',
    mono: true,
    title: (c) => (c.isComputed ? c.computedDefinition : c.defaultDefinition) ?? undefined,
    cell: (c) =>
      c.isComputed ? (
        <>
          <span className="mr-1.5 font-sans text-tertiary">{c.isPersisted ? 'computed, persisted' : 'computed'}</span>
          {c.computedDefinition ?? <span className="font-sans text-tertiary">not visible</span>}
        </>
      ) : (
        (c.defaultDefinition ?? (c.defaultName ? <span className="font-sans text-tertiary">not visible</span> : null))
      ),
  },
];

/** Identity and Default/computed only appear when some column uses them, so the docked pane stays narrow. */
function columnColumns(columns: readonly InspectorColumn[]): ReadonlyArray<GridColumn<InspectorColumn>> {
  const used: Record<string, boolean> = {
    identity: columns.some((c) => c.isIdentity),
    default: columns.some((c) => c.isComputed || c.defaultDefinition != null || c.defaultName != null),
  };
  return COLUMN_COLUMNS.filter((col) => used[col.key] !== false);
}

const INDEX_COLUMNS: ReadonlyArray<GridColumn<InspectorIndex>> = [
  {
    key: 'name',
    label: 'Name',
    width: '24%',
    title: (i) => i.name,
    cell: (i) => <span className="text-primary">{i.name}</span>,
  },
  {
    key: 'type',
    label: 'Type',
    width: '18%',
    cell: (i) =>
      [
        i.isPrimaryKey ? 'Primary key' : i.isUniqueConstraint ? 'Unique constraint' : i.isUnique ? 'Unique' : null,
        i.typeDesc.toLowerCase(),
      ]
        .filter(Boolean)
        .join(', ') + (i.isDisabled ? ', disabled' : ''),
  },
  {
    key: 'keys',
    label: 'Key columns',
    width: '22%',
    mono: true,
    title: (i) => i.keyColumns.map((k) => `${k.name} ${k.descending ? 'DESC' : 'ASC'}`).join(', '),
    cell: (i) =>
      i.keyColumns.length === 0 ? (
        <None />
      ) : (
        i.keyColumns.map((k, n) => (
          <span key={k.name}>
            {n > 0 ? ', ' : ''}
            {k.name}
            {k.descending ? <span className="text-tertiary"> DESC</span> : null}
          </span>
        ))
      ),
  },
  {
    key: 'include',
    label: 'Included',
    width: '16%',
    mono: true,
    title: (i) => i.includedColumns.join(', '),
    cell: (i) => (i.includedColumns.length ? i.includedColumns.join(', ') : <None />),
  },
  {
    key: 'filter',
    label: 'Filter',
    mono: true,
    title: (i) => i.filterDefinition ?? undefined,
    cell: (i) => i.filterDefinition ?? <None />,
  },
];

const ACTION = (a: string) => a.replaceAll('_', ' ').toLowerCase();

const FK_COLUMNS: ReadonlyArray<GridColumn<InspectorForeignKey>> = [
  {
    key: 'name',
    label: 'Name',
    width: '24%',
    title: (f) => f.name,
    cell: (f) => <span className="text-primary">{f.name}</span>,
  },
  {
    key: 'cols',
    label: 'Columns',
    width: '18%',
    mono: true,
    title: (f) => f.columns.join(', '),
    cell: (f) => f.columns.join(', '),
  },
  {
    key: 'ref',
    label: 'References',
    width: '28%',
    mono: true,
    title: (f) => `${f.referencedObject} (${f.referencedColumns.join(', ')})`,
    cell: (f) => (
      <>
        {f.referencedObject}
        <span className="text-tertiary"> ({f.referencedColumns.join(', ')})</span>
      </>
    ),
  },
  { key: 'del', label: 'On delete', cell: (f) => ACTION(f.onDelete) },
  { key: 'upd', label: 'On update', cell: (f) => ACTION(f.onUpdate) },
  {
    key: 'state',
    label: 'State',
    cell: (f) =>
      f.isDisabled ? 'disabled' : f.isNotTrusted ? 'not trusted' : <span className="text-tertiary">enabled</span>,
  },
];

const CONSTRAINT_COLUMNS: ReadonlyArray<GridColumn<InspectorConstraint>> = [
  {
    key: 'name',
    label: 'Name',
    width: '26%',
    title: (c) => c.name,
    cell: (c) => <span className="text-primary">{c.name}</span>,
  },
  { key: 'type', label: 'Type', width: 96, cell: (c) => c.type.toLowerCase() },
  {
    key: 'cols',
    label: 'Columns',
    width: '20%',
    mono: true,
    title: (c) => c.columns.join(', '),
    cell: (c) => (c.columns.length ? c.columns.join(', ') : <None />),
  },
  {
    key: 'def',
    label: 'Definition',
    mono: true,
    title: (c) => c.definition ?? undefined,
    cell: (c) =>
      c.definition ??
      (c.type === 'CHECK' || c.type === 'DEFAULT' ? (
        <span className="font-sans text-tertiary">not visible</span>
      ) : (
        <None />
      )),
  },
];

const TRIGGER_COLUMNS: ReadonlyArray<GridColumn<InspectorTrigger>> = [
  {
    key: 'name',
    label: 'Name',
    width: '34%',
    title: (t) => t.name,
    cell: (t) => <span className="text-primary">{t.name}</span>,
  },
  { key: 'when', label: 'Fires', width: 90, cell: (t) => (t.isInsteadOf ? 'instead of' : 'after') },
  { key: 'events', label: 'Events', cell: (t) => t.events.join(', ') },
  {
    key: 'state',
    label: 'State',
    width: 80,
    cell: (t) => (t.isDisabled ? 'disabled' : <span className="text-tertiary">enabled</span>),
  },
];

const PARAM_COLUMNS: ReadonlyArray<GridColumn<RoutineParameter>> = [
  {
    key: 'name',
    label: 'Name',
    width: '24%',
    mono: true,
    title: (p) => p.name,
    cell: (p) => <span className="text-primary">{p.name}</span>,
  },
  { key: 'type', label: 'Type', width: '22%', mono: true, title: typeText, cell: typeText },
  {
    key: 'dir',
    label: 'Direction',
    width: 96,
    cell: (p) =>
      (p.direction === 'INOUT' ? 'input/output' : p.direction === 'OUT' ? 'output' : 'input') +
      (p.isReadOnly ? ', readonly' : ''),
  },
  {
    key: 'default',
    label: 'Default',
    mono: true,
    title: (p) => p.defaultValue ?? undefined,
    cell: (p) => p.defaultValue ?? (p.hasDefault ? <span className="font-sans text-tertiary">yes</span> : <None />),
  },
];
