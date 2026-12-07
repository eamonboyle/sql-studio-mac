/**
 * schema-inspector renderer API. Other features import only from here.
 *
 *   openInspector({ profileId, database, schema, name, category: 'table' }, 'indexes');
 *   <InspectorPanel />   mounted once by the workspace layout, docked right of the editor/results;
 *                        renders nothing while closed (useInspectorStore(s => s.target) tells the layout).
 */
export { InspectorPanel } from './InspectorPanel';
export {
  openInspector,
  useInspectorStore,
  type InspectorCategory,
  type InspectorTab,
  type InspectorTarget,
} from './inspectorStore';
