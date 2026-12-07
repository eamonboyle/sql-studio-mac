/**
 * Workspace contracts. Isomorphic: zod + types only.
 *
 * Sections of workspace.json: `layout` (panes) and `tabs` (open query tabs). Tab SQL text is
 * only present when the user opted in with settings.restoreUnsavedText.
 */
import { z } from 'zod';
import { defineInvoke, output } from '@shared/ipc/contract';

export const WORKSPACE_VERSION = 1;

export const LAYOUT_LIMITS = Object.freeze({
  explorerMin: 180,
  explorerMax: 520,
  explorerDefault: 260,
  /** Editor share of the editor/results split. */
  editorRatioMin: 0.15,
  editorRatioMax: 0.85,
  editorRatioDefault: 0.5,
  /** Schema inspector share of the editor area when it is docked open. */
  inspectorRatioMin: 0.2,
  inspectorRatioMax: 0.75,
  inspectorRatioDefault: 0.45,
  inspectorMinWidth: 360,
});

export const WorkspaceLayoutSchema = z.object({
  explorerWidth: z
    .number()
    .int()
    .min(LAYOUT_LIMITS.explorerMin)
    .max(LAYOUT_LIMITS.explorerMax)
    .default(LAYOUT_LIMITS.explorerDefault),
  explorerCollapsed: z.boolean().default(false),
  editorRatio: z
    .number()
    .min(LAYOUT_LIMITS.editorRatioMin)
    .max(LAYOUT_LIMITS.editorRatioMax)
    .default(LAYOUT_LIMITS.editorRatioDefault),
  maximized: z.enum(['none', 'editor', 'results']).default('none'),
  inspectorRatio: z
    .number()
    .min(LAYOUT_LIMITS.inspectorRatioMin)
    .max(LAYOUT_LIMITS.inspectorRatioMax)
    .default(LAYOUT_LIMITS.inspectorRatioDefault),
});

export type WorkspaceLayout = z.output<typeof WorkspaceLayoutSchema>;
export const DEFAULT_LAYOUT: Readonly<WorkspaceLayout> = Object.freeze(WorkspaceLayoutSchema.parse({}));

export const workspaceGetLayout = defineInvoke('workspace:getLayout', z.undefined(), output<WorkspaceLayout>());

export const workspaceSetLayout = defineInvoke(
  'workspace:setLayout',
  WorkspaceLayoutSchema.strict(),
  output<WorkspaceLayout>(),
);

// ---- query tabs ------------------------------------------------------------------------------

export const TABS_LIMITS = Object.freeze({
  maxTabs: 100,
  /** Unsaved text larger than this is not persisted (the tab is restored empty). */
  maxTextLength: 2_000_000,
});

export const PersistedTabSchema = z.object({
  id: z.string().min(1).max(100),
  title: z.string().min(1).max(200),
  customTitle: z.boolean().optional(),
  /** Dialog-chosen .sql file; re-read through query-editor:readFile on restore. */
  filePath: z.string().min(1).max(4096).optional(),
  profileId: z.string().min(1).max(200).optional(),
  database: z.string().min(1).max(128).optional(),
  /** Unsaved SQL text: ONLY written when settings.restoreUnsavedText is on. */
  text: z.string().max(TABS_LIMITS.maxTextLength).optional(),
  /** The persisted text differs from the file / is unsaved. */
  dirty: z.boolean().optional(),
});
export type PersistedTab = z.output<typeof PersistedTabSchema>;

export const WorkspaceTabsSchema = z.object({
  tabs: z.array(PersistedTabSchema).max(TABS_LIMITS.maxTabs),
  activeTabId: z.string().max(100),
  wordWrap: z.boolean().default(false),
});
export type WorkspaceTabs = z.output<typeof WorkspaceTabsSchema>;

export const workspaceGetTabs = defineInvoke('workspace:getTabs', z.undefined(), output<WorkspaceTabs | null>());

export const workspaceSetTabs = defineInvoke('workspace:setTabs', WorkspaceTabsSchema.strict(), output<void>());
