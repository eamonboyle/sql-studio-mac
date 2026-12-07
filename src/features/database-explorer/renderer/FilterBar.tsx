import { useEffect, useRef } from 'react';
import { Search, X } from 'lucide-react';
import { Input, cn } from '@shared/ui';
import { useExplorerStore } from './explorerStore';
import { nodeId, scopeKey } from './tree';

const DEBOUNCE_MS = 150;

/** "Filter objects in <db>": searches the selected database (explorer:search) and replaces its subtree with matches. */
export function FilterBar() {
  const scope = useExplorerStore((s) => s.filterScope);
  const key = scope ? scopeKey(scope.profileId, scope.database) : undefined;
  const text = useExplorerStore((s) => (key ? (s.filterInput[key] ?? '') : ''));
  const store = useExplorerStore.getState;
  const inputRef = useRef<HTMLInputElement>(null);

  // Keyed on the scope key, not the scope object: every row selection creates a new scope object, and
  // re-applying an unchanged filter would re-expand a database the user just collapsed.
  useEffect(() => {
    const current = store().filterScope;
    if (!key || !current) return;
    const timer = setTimeout(() => {
      if ((store().filters[key] ?? '') === text.trim()) return;
      store().applyFilter(current, text);
      if (text.trim()) store().setExpanded(nodeId.database(current.profileId, current.database), true);
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [key, text, store]);

  return (
    <div className="flex h-8 shrink-0 items-center border-b border-subtle px-2">
      <div className="relative w-full">
        <Search
          size={14}
          strokeWidth={1.75}
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-tertiary"
        />
        <Input
          ref={inputRef}
          aria-label="Filter objects"
          data-testid="explorer-filter"
          disabled={!scope}
          value={text}
          placeholder={scope ? `Filter objects in ${scope.database}` : 'Select a database to filter'}
          className={cn('pl-6.5', text && 'pr-6')}
          onChange={(e) => scope && store().setFilterInput(scope, e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && scope && text) {
              e.preventDefault();
              e.stopPropagation();
              store().clearFilter(scope);
            }
          }}
        />
        {text ? (
          <button
            type="button"
            aria-label="Clear filter"
            className="absolute top-1/2 right-1 inline-flex size-4.5 -translate-y-1/2 items-center justify-center rounded-control text-tertiary hover:bg-hover hover:text-primary"
            onClick={() => {
              if (scope) store().clearFilter(scope);
              inputRef.current?.focus();
            }}
          >
            <X size={14} strokeWidth={1.75} />
          </button>
        ) : null}
      </div>
    </div>
  );
}
