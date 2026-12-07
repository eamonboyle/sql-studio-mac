import { ContextMenuContent, ContextMenuItem, ContextMenuSeparator } from '@shared/ui';
import { useSettingsStore } from '@features/settings/renderer';
import { useExplorerStore } from './explorerStore';
import { copyQualifiedName, copyText, inspect, newQuery, scriptAs, selectTop } from './actions';
import type { NodeRef, ObjectTarget } from './tree';

/** Runs an action, reporting failures (and action notices) in the explorer's notice bar. */
function run(action: () => Promise<unknown> | unknown): void {
  const notify = useExplorerStore.getState().notify;
  Promise.resolve()
    .then(action)
    .then((result) => {
      if (result && typeof result === 'object' && 'message' in result)
        notify(String((result as { message: string }).message));
    })
    .catch((err: unknown) => notify(err instanceof Error ? err.message : 'The action failed.', 'error'));
}

/** Context menu items for a tree node (brief §7). Returns null when the node has no menu. */
export function TreeMenu({ target }: { target: NodeRef | undefined }) {
  const topN = useSettingsStore((s) => s.settings.selectTopCount);
  if (!target) return null;
  const store = useExplorerStore.getState;

  switch (target.type) {
    case 'databases':
    case 'system-databases':
    case 'database-snapshots':
      return (
        <ContextMenuContent data-testid="explorer-menu">
          <ContextMenuItem onSelect={() => run(() => store().refresh(target.profileId))}>Refresh</ContextMenuItem>
        </ContextMenuContent>
      );
    case 'database': {
      const db = target.database;
      return (
        <ContextMenuContent data-testid="explorer-menu">
          <ContextMenuItem disabled={!db.accessible} onSelect={() => newQuery(target.profileId, db.name)}>
            New query
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => run(() => store().refresh(target.profileId, db.name))}>
            Refresh
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => run(() => copyText(db.name))}>Copy name</ContextMenuItem>
        </ContextMenuContent>
      );
    }
    case 'folder':
    case 'child-folder':
      return (
        <ContextMenuContent data-testid="explorer-menu">
          <ContextMenuItem onSelect={() => run(() => store().refresh(target.profileId, target.database))}>
            Refresh
          </ContextMenuItem>
        </ContextMenuContent>
      );
    case 'object':
      return <ObjectMenu target={target} topN={topN} />;
    case 'leaf':
      return (
        <ContextMenuContent data-testid="explorer-menu">
          <ContextMenuItem onSelect={() => run(() => copyText(target.name))}>Copy name</ContextMenuItem>
        </ContextMenuContent>
      );
    default:
      return null;
  }
}

function ObjectMenu({ target, topN }: { target: ObjectTarget; topN: number }) {
  const { category, object } = target;
  const copyName = <ContextMenuItem onSelect={() => run(() => copyText(object.name))}>Copy name</ContextMenuItem>;
  const copyQualified = (
    <ContextMenuItem onSelect={() => run(() => copyQualifiedName(target))}>Copy qualified name</ContextMenuItem>
  );

  if (category === 'table' || category === 'view') {
    const counts = topN === 100 ? [100] : [topN, 100];
    return (
      <ContextMenuContent data-testid="explorer-menu">
        {counts.map((n) => (
          <ContextMenuItem key={n} onSelect={() => run(() => selectTop(target, n))}>
            Select top {n} rows
          </ContextMenuItem>
        ))}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => inspect(target, 'columns')}>View columns</ContextMenuItem>
        <ContextMenuItem onSelect={() => inspect(target, 'indexes')}>View indexes</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => run(() => scriptAs(target, 'select'))}>Script as SELECT</ContextMenuItem>
        {category === 'table' ? (
          <>
            <ContextMenuItem onSelect={() => run(() => scriptAs(target, 'insert'))}>Script as INSERT</ContextMenuItem>
            <ContextMenuItem onSelect={() => run(() => scriptAs(target, 'update'))}>Script as UPDATE</ContextMenuItem>
          </>
        ) : null}
        <ContextMenuSeparator />
        {copyName}
        {copyQualified}
      </ContextMenuContent>
    );
  }
  if (category === 'procedure') {
    return (
      <ContextMenuContent data-testid="explorer-menu">
        <ContextMenuItem onSelect={() => inspect(target, 'definition')}>View definition</ContextMenuItem>
        <ContextMenuItem onSelect={() => run(() => scriptAs(target, 'execute'))}>Script as EXECUTE</ContextMenuItem>
        <ContextMenuItem onSelect={() => run(() => scriptAs(target, 'alter'))}>Script as ALTER</ContextMenuItem>
        <ContextMenuItem onSelect={() => inspect(target, 'parameters')}>View parameters</ContextMenuItem>
        <ContextMenuSeparator />
        {copyQualified}
      </ContextMenuContent>
    );
  }
  if (category === 'function') {
    return (
      <ContextMenuContent data-testid="explorer-menu">
        <ContextMenuItem onSelect={() => inspect(target, 'definition')}>View definition</ContextMenuItem>
        <ContextMenuItem onSelect={() => inspect(target, 'parameters')}>View parameters</ContextMenuItem>
        <ContextMenuSeparator />
        {copyQualified}
      </ContextMenuContent>
    );
  }
  // Synonyms: names only.
  return (
    <ContextMenuContent data-testid="explorer-menu">
      {copyName}
      {copyQualified}
    </ContextMenuContent>
  );
}
