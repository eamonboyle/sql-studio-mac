import { useRef } from 'react';
import { envColor, isProduction } from '@shared/environment';
import { ExplorerPanel } from '@features/database-explorer/renderer';
import { QueryToolbar, SqlEditor, TabStrip, useActiveTab } from '@features/query-editor/renderer';
import { SidebarViews } from '@features/query-history/renderer';
import { ResultsPanel } from '@features/query-results/renderer';
import { InspectorPanel, useInspectorStore } from '@features/schema-inspector/renderer';
import { useLayoutStore } from '@features/workspace/renderer';
import { LAYOUT_LIMITS } from '@features/workspace/contracts';
import { Resizer } from './Resizer';

const RESULTS_HEADER = 28;

/** Explorer | (tabs, toolbar, (editor / results) | inspector). */
export function Workspace() {
  const explorerWidth = useLayoutStore((s) => s.explorerWidth);
  const explorerCollapsed = useLayoutStore((s) => s.explorerCollapsed);
  const editorRatio = useLayoutStore((s) => s.editorRatio);
  const maximized = useLayoutStore((s) => s.maximized);
  const setExplorerWidth = useLayoutStore((s) => s.setExplorerWidth);
  const setEditorRatio = useLayoutStore((s) => s.setEditorRatio);
  const toggleMaximized = useLayoutStore((s) => s.toggleMaximized);
  const inspectorRatio = useLayoutStore((s) => s.inspectorRatio);
  const setInspectorRatio = useLayoutStore((s) => s.setInspectorRatio);
  const inspectorOpen = useInspectorStore((s) => Boolean(s.target));
  const tab = useActiveTab();
  const splitRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const railColor = tab?.environment ? envColor(tab.environment, tab.environmentColor) : 'transparent';
  const production = isProduction(tab?.environment);

  const editorStyle =
    maximized === 'editor'
      ? { flex: '1 1 0' }
      : maximized === 'results'
        ? { flex: '0 0 0', minHeight: 0 }
        : { flex: `${editorRatio} 1 0` };
  const resultsStyle =
    maximized === 'editor'
      ? { flex: `0 0 ${RESULTS_HEADER}px` }
      : maximized === 'results'
        ? { flex: '1 1 0' }
        : { flex: `${1 - editorRatio} 1 0` };

  return (
    <div className="flex min-h-0 flex-1">
      {/* Kept mounted while hidden: the sidebar owns `view.toggleHistory`, which must also reopen it. */}
      <aside
        className="shrink-0 bg-sidebar"
        style={{ width: explorerWidth }}
        aria-label="Explorer"
        data-pane="explorer"
        hidden={explorerCollapsed}
      >
        <SidebarViews explorer={<ExplorerPanel />} />
      </aside>
      {explorerCollapsed ? null : (
        <Resizer
          orientation="vertical"
          label="Resize explorer"
          onResize={(x) => setExplorerWidth(x)}
          onDoubleClick={() => setExplorerWidth(LAYOUT_LIMITS.explorerDefault)}
          onKeyboardStep={(d) => setExplorerWidth(explorerWidth + d)}
        />
      )}

      <main className="flex min-w-0 flex-1 flex-col bg-surface">
        <TabStrip />
        <QueryToolbar />
        <div ref={bodyRef} className="flex min-h-0 flex-1">
          <div ref={splitRef} className="flex min-h-0 min-w-80 flex-1 flex-col">
            <section
              className="relative flex min-h-0 overflow-hidden"
              style={editorStyle}
              aria-label="Editor"
              data-testid="editor-region"
              data-pane="editor"
            >
              <div
                aria-hidden
                className="w-0.5 shrink-0"
                style={{ background: railColor }}
                data-testid="context-rail"
              />
              <div className="relative min-w-0 flex-1">
                {production ? (
                  <div
                    aria-hidden
                    className="absolute inset-x-0 top-0 z-10 h-1"
                    style={{
                      background: `repeating-linear-gradient(135deg, var(--env-production) 0 6px, transparent 6px 12px)`,
                      opacity: 0.55,
                    }}
                  />
                ) : null}
                <SqlEditor />
              </div>
            </section>
            <Resizer
              orientation="horizontal"
              label="Resize editor and results"
              onResize={(y) => {
                const rect = splitRef.current?.getBoundingClientRect();
                if (rect && rect.height > 0) setEditorRatio((y - rect.top) / rect.height);
              }}
              onDoubleClick={() => toggleMaximized('editor')}
              onKeyboardStep={(d) => {
                const h = splitRef.current?.getBoundingClientRect().height ?? 0;
                if (h > 0) setEditorRatio(editorRatio + d / h);
              }}
            />
            <section className="min-h-0 overflow-hidden" style={resultsStyle} aria-label="Results" data-pane="results">
              <ResultsPanel maximized={maximized === 'results'} onToggleMaximize={() => toggleMaximized('results')} />
            </section>
          </div>
          {inspectorOpen ? (
            <>
              <Resizer
                orientation="vertical"
                label="Resize inspector"
                onResize={(x) => {
                  const rect = bodyRef.current?.getBoundingClientRect();
                  if (rect && rect.width > 0) setInspectorRatio((rect.right - x) / rect.width);
                }}
                onDoubleClick={() => setInspectorRatio(LAYOUT_LIMITS.inspectorRatioDefault)}
                onKeyboardStep={(d) => {
                  const w = bodyRef.current?.getBoundingClientRect().width ?? 0;
                  if (w > 0) setInspectorRatio(inspectorRatio - d / w);
                }}
              />
              <aside
                className="min-h-0 shrink-0 overflow-hidden"
                style={{
                  width: `${inspectorRatio * 100}%`,
                  minWidth: LAYOUT_LIMITS.inspectorMinWidth,
                  maxWidth: 'calc(100% - 320px)',
                }}
                aria-label="Schema inspector"
                data-pane="inspector"
              >
                <InspectorPanel />
              </aside>
            </>
          ) : null}
        </div>
      </main>
    </div>
  );
}
