/**
 * query-editor renderer API. Other features import only from here.
 *
 *   openQueryTab({ sql, title, profileId, database, run })  new tab after the active one (an empty query for a
 *                                                           connection reuses a pristine active tab); returns its id
 *   revealEditorLine(tabId, line, column?)                  activate tab, move cursor, flash the line
 *   focusEditor()                                           focus Monaco (next frame)
 *   useTabsStore / useActiveTab / getActiveTab / QueryTab   tab metadata (text lives in Monaco models)
 *
 * App shell wiring: <TabStrip/>, <QueryToolbar/>, <SqlEditor/>, <EditorDialogs/>,
 * startQueryEditor() once at bootstrap, registerQueryEditorCommands() with the app commands,
 * flushTabs() before the window closes or the app quits (the tab write is otherwise debounced).
 */
export { SqlEditor } from './SqlEditor';
export {
  monaco,
  defineMonacoTheme,
  MONACO_THEME,
  SQL_LANGUAGE_ID,
  SQL_UNICODE_HIGHLIGHT,
  TSQL_LANGUAGE_ID,
} from './monaco';
export { TabStrip } from './TabStrip';
export { QueryToolbar } from './QueryToolbar';
export { EditorDialogs } from './EditorDialogs';
export { useTabsStore, useActiveTab, getActiveTab, type QueryTab, type TabContext } from './tabsStore';
export { openQueryTab, revealEditorLine, type OpenQueryTabOptions } from './api';
export { registerQueryEditorCommands } from './commands';
export { focusEditor } from './actions';
export { startQueryEditor } from './bootstrap';
export { persistTabsNow as flushTabs } from './persistence';
export { useEditorUiStore, type CursorInfo } from './editorUiStore';
export { useExecutionSummary, useTabStatus, type ExecutionSummary } from './execution';
