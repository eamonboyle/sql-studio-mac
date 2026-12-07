/**
 * query-results renderer API. Other features import only from here.
 *
 *   ResultsPanel                         results region for the active tab (Workspace layout)
 *   registerResultsToolbarItem(item)     add a control to the results header (e.g. Export menu);
 *                                        item.render(ctx) gets { tabId, execution, resultSet, running, copy }
 *   buildTsv / escapeTsvField            Excel-compatible TSV (NULL → "NULL")
 */
export { ResultsPanel } from './ResultsPanel';
export { ResultsView } from './ResultsView';
export {
  registerResultsToolbarItem,
  useResultsStore,
  type ResultsToolbarContext,
  type ResultsToolbarItem,
} from './resultsStore';
export { buildTsv, buildTsvAsync, escapeTsvField, type TsvRequest } from './model/tsv';
export type { CopyMode, ResultsGridApi } from './grid/ResultsGrid';
