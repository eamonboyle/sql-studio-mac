# Screenshots

SQL Studio at 1440×900, against the synthetic `sqlstudio_test` database from `tests/fixtures/`. Dark theme
throughout, with light-theme versions of the key screens. Click an image to see it full size.

Regenerate with `corepack pnpm screenshots` (needs the test SQL Server; see [tests/fixtures](../tests/fixtures/README.md)).

## Getting connected

**First launch.** No connections yet, and one clear next step.

![First launch with no connections](01-welcome-dark.png)

**New connection.** Server, sign-in, environment tag and advanced options, with Test connection before you save.

![New connection dialog](02-new-connection-dialog-dark.png)

**Connected.** The explorer lists the server's databases; system databases are grouped in their own folder.

![Connected explorer, dark](03-connected-explorer-dark.png)
![Connected explorer, light](03-connected-explorer-light.png)

## Browsing the schema

**Object tree.** A database expanded down to the columns, keys and indexes of `sales.Orders`.

![Expanded database hierarchy](04-expanded-hierarchy-dark.png)

**Schema inspector.** Columns of `sales.Orders` with types, keys, identity and defaults, docked beside the editor.

![Schema inspector, dark](05-schema-inspector-dark.png)
![Schema inspector, light](05-schema-inspector-light.png)

**Procedure definition.** The source of `dbo.usp_WithParams` in a read-only editor, ready to copy or open as a query.

![Stored procedure definition](06-stored-procedure-definition-dark.png)

## Writing queries

**Editor.** T-SQL highlighting for a query with a CTE, joins, comments and a Unicode string.

![Query editor, dark](07-editor-dark.png)
![Query editor, light](07-editor-light.png)

**Tabs.** Several queries open at once, each keeping its own text, connection and database.

![Multiple query tabs](08-multiple-tabs-dark.png)

**Autocomplete.** Column suggestions after the `o.` alias for `sales.Orders`.

![Autocomplete suggestions](18-autocomplete-dark.png)

## Results

**Results grid.** A customer and orders join. NULLs are shown in italics, and Unicode text displays as stored.

![Query results, dark](09-query-results-dark.png)
![Query results, light](09-query-results-light.png)

**Multiple result sets.** A stored procedure that returns three result sets, each in its own tab, including one with no rows.

![Multiple result sets](10-multiple-result-sets-dark.png)

**Errors.** A SQL Server error in Messages, in the familiar `Msg 208, Level 16` format. Click it to jump to the line.

![SQL error in Messages, dark](11-sql-error-dark.png)
![SQL error in Messages, light](11-sql-error-light.png)

**Large results.** A 100,000-row table. The banner says exactly how many rows are shown and how many came back.

![Large result set with the preview-limit banner](12-large-result-set-dark.png)

**Value inspector.** A long JSON value opened from a cell and formatted for reading.

![Value inspector showing formatted JSON](19-value-inspector-dark.png)

## Exports and history

**Export.** Save the current result set as CSV or Excel, or copy the selection for pasting into a spreadsheet.

![Export menu](13-export-menu-dark.png)

**Query history.** Optional and off by default. A searchable list of queries you've run, which you can reopen in a new tab.

![Query history panel](14-query-history-dark.png)

## Production safety

**Production indicators.** A connection tagged Production gets a red rail and hatched band on the editor, a "Run on
production" button and a red status bar tag.

![Production indicators](16-production-indicators-dark.png)

**Run confirmation.** Before running on production, SQL Studio shows the server, database and the start of the SQL.

![Production run confirmation](17-production-confirmation-dark.png)

## Settings and shortcuts

**Settings.** Theme, zoom, editor font and results density, applied as you change them.

![Settings, appearance section](15-settings-dark.png)

**Keyboard shortcuts.** Everything bound to a key, from Help > Keyboard shortcuts.

![Keyboard shortcuts dialog](20-keyboard-shortcuts-dark.png)
