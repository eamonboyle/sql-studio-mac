/** Lets the explorer panel move keyboard focus between connection rows and each profile's tree. */
export interface TreeHandle {
  focusFirst(): boolean;
  focusLast(): boolean;
}

const trees = new Map<string, TreeHandle>();

export function registerTree(profileId: string, handle: TreeHandle): () => void {
  trees.set(profileId, handle);
  return () => {
    if (trees.get(profileId) === handle) trees.delete(profileId);
  };
}

export function treeFor(profileId: string): TreeHandle | undefined {
  return trees.get(profileId);
}

/** Focuses the connection row for a profile (owned by the connections feature). */
export function focusConnectionRow(profileId: string): boolean {
  const el = document.querySelector<HTMLElement>(
    `[data-testid="connection-row"][data-profile-id="${CSS.escape(profileId)}"]`,
  );
  el?.focus();
  return Boolean(el);
}

/** Profile ids in on-screen order. */
export function connectionOrder(): string[] {
  return [...document.querySelectorAll<HTMLElement>('[data-testid="connection-row"]')].map(
    (el) => el.dataset.profileId ?? '',
  );
}
