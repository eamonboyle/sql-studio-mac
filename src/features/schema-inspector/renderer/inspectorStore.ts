/** Schema inspector panel state: which object is open, the active tab and its loaded details. */
import { create } from 'zustand';
import { ipc, IpcClientError } from '@shared/ipc/renderer/client';
import type { AppError } from '@shared/types';
import { inspectorRoutine, inspectorTable, type RoutineDetails, type TableDetails } from '../contracts';

export type InspectorCategory = 'table' | 'view' | 'procedure' | 'function';
export type InspectorTab =
  'columns' | 'indexes' | 'foreignKeys' | 'constraints' | 'triggers' | 'definition' | 'parameters';

export interface InspectorTarget {
  profileId: string;
  database: string;
  schema: string;
  name: string;
  category: InspectorCategory;
}

export const TABS: Record<InspectorCategory, ReadonlyArray<{ id: InspectorTab; label: string }>> = {
  table: [
    { id: 'columns', label: 'Columns' },
    { id: 'indexes', label: 'Indexes' },
    { id: 'foreignKeys', label: 'Foreign keys' },
    { id: 'constraints', label: 'Constraints' },
    { id: 'triggers', label: 'Triggers' },
  ],
  view: [
    { id: 'columns', label: 'Columns' },
    { id: 'indexes', label: 'Indexes' },
    { id: 'triggers', label: 'Triggers' },
    { id: 'definition', label: 'Definition' },
  ],
  procedure: [
    { id: 'definition', label: 'Definition' },
    { id: 'parameters', label: 'Parameters' },
  ],
  function: [
    { id: 'definition', label: 'Definition' },
    { id: 'parameters', label: 'Parameters' },
  ],
};

type Load<T> = { status: 'loading' } | { status: 'loaded'; data: T } | { status: 'error'; error: AppError };

function toAppError(err: unknown): AppError {
  if (err instanceof IpcClientError) return err.error;
  return { code: 'internal', kind: 'internal', message: 'Something went wrong. See the application log for details.' };
}

interface InspectorState {
  target?: InspectorTarget;
  tab: InspectorTab;
  table?: Load<TableDetails | null>;
  routine?: Load<RoutineDetails>;
  /** Bumped on every open so the panel can take focus. */
  openCount: number;
  open(target: InspectorTarget, tab?: InspectorTab): void;
  setTab(tab: InspectorTab): void;
  close(): void;
  reload(): void;
}

const sameTarget = (a?: InspectorTarget, b?: InspectorTarget) =>
  Boolean(
    a && b && a.profileId === b.profileId && a.database === b.database && a.schema === b.schema && a.name === b.name,
  );

function needsTable(c: InspectorCategory) {
  return c === 'table' || c === 'view';
}
function needsRoutine(c: InspectorCategory, tab: InspectorTab) {
  return c === 'procedure' || c === 'function' || tab === 'definition';
}

export const useInspectorStore = create<InspectorState>((set, get) => {
  const fetchTable = async (target: InspectorTarget) => {
    set({ table: { status: 'loading' } });
    try {
      const data = await ipc.invoke(inspectorTable, target);
      if (sameTarget(get().target, target)) set({ table: { status: 'loaded', data } });
    } catch (err) {
      if (sameTarget(get().target, target)) set({ table: { status: 'error', error: toAppError(err) } });
    }
  };
  const fetchRoutine = async (target: InspectorTarget) => {
    set({ routine: { status: 'loading' } });
    try {
      const data = await ipc.invoke(inspectorRoutine, target);
      if (sameTarget(get().target, target)) set({ routine: { status: 'loaded', data } });
    } catch (err) {
      if (sameTarget(get().target, target)) set({ routine: { status: 'error', error: toAppError(err) } });
    }
  };
  const ensure = () => {
    const { target, tab, table, routine } = get();
    if (!target) return;
    if (needsTable(target.category) && (!table || table.status === 'error')) void fetchTable(target);
    if (needsRoutine(target.category, tab) && (!routine || routine.status === 'error')) void fetchRoutine(target);
  };

  return {
    tab: 'columns',
    openCount: 0,
    open(target, tab) {
      const tabs = TABS[target.category];
      const next = tab && tabs.some((t) => t.id === tab) ? tab : tabs[0]!.id;
      const keep = sameTarget(get().target, target);
      set((s) => ({
        target,
        tab: next,
        table: keep ? s.table : undefined,
        routine: keep ? s.routine : undefined,
        openCount: s.openCount + 1,
      }));
      ensure();
    },
    setTab(tab) {
      set({ tab });
      ensure();
    },
    close() {
      set({ target: undefined, table: undefined, routine: undefined });
    },
    reload() {
      set({ table: undefined, routine: undefined });
      ensure();
    },
  };
});

/** Opens the inspector for an object (from the explorer tree / context menu). */
export function openInspector(target: InspectorTarget, tab?: InspectorTab): void {
  useInspectorStore.getState().open(target, tab);
}
