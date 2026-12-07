/**
 * workspace - main process: workspace.json, an object keyed by section ({ layout, tabs }).
 * Tab SQL text arrives only when the renderer's restoreUnsavedText setting is on.
 */
import type { MainContext } from '@app/main/context';
import {
  DEFAULT_LAYOUT,
  WORKSPACE_VERSION,
  WorkspaceLayoutSchema,
  WorkspaceTabsSchema,
  workspaceGetLayout,
  workspaceGetTabs,
  workspaceSetLayout,
  workspaceSetTabs,
  type WorkspaceLayout,
} from '../contracts';

export const WORKSPACE_FILE = 'workspace.json';

type WorkspaceFile = Record<string, unknown> & { layout?: unknown; tabs?: unknown };

export async function registerWorkspaceIpc(ctx: MainContext): Promise<void> {
  const read = async (): Promise<WorkspaceFile> =>
    (
      await ctx.storage.readJson<WorkspaceFile>(WORKSPACE_FILE, {
        version: WORKSPACE_VERSION,
        fallback: () => ({}),
        parse: (data) =>
          typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as WorkspaceFile) : undefined,
      })
    ).data;

  const toLayout = (raw: unknown): WorkspaceLayout => {
    const parsed = WorkspaceLayoutSchema.safeParse(raw ?? {});
    return parsed.success ? parsed.data : { ...DEFAULT_LAYOUT };
  };

  let file = await read();

  ctx.handle(workspaceGetLayout, () => toLayout(file.layout));

  ctx.handle(workspaceSetLayout, async (layout) => {
    file = { ...file, layout };
    await ctx.storage.writeJsonAtomic(WORKSPACE_FILE, file, WORKSPACE_VERSION);
    return layout;
  });

  ctx.handle(workspaceGetTabs, () => {
    const parsed = WorkspaceTabsSchema.safeParse(file.tabs);
    return parsed.success ? parsed.data : null;
  });

  ctx.handle(workspaceSetTabs, async (tabs) => {
    file = { ...file, tabs };
    await ctx.storage.writeJsonAtomic(WORKSPACE_FILE, file, WORKSPACE_VERSION);
  });
}
