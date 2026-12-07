/**
 * SQL formatting with sql-formatter's T-SQL dialect. GO separator lines (and comment-only
 * batches) are kept verbatim; each batch is formatted on its own so GO never confuses the parser.
 */
import { formatDialect, transactsql } from 'sql-formatter';
import { splitBatches } from '@shared/sql/batches';
import type { Settings } from '@features/settings/contracts';

export type FormattingOptions = Settings['formatting'];

function formatBatch(sql: string, options: FormattingOptions): string {
  return formatDialect(sql, {
    dialect: transactsql,
    keywordCase: options.keywordCase,
    dataTypeCase: options.keywordCase,
    functionCase: options.keywordCase,
    tabWidth: options.indent,
    useTabs: options.tabs,
    linesBetweenQueries: 1,
  });
}

/** Formats a script. Throws an Error with a readable message when the SQL can't be parsed. */
export function formatSql(sql: string, options: FormattingOptions): string {
  const split = splitBatches(sql);
  if ('error' in split) throw new Error(`Line ${split.error.line}: ${split.error.message}`);
  let out = '';
  let pos = 0;
  for (const batch of split.batches) {
    out += sql.slice(pos, batch.startOffset);
    const body = batch.text.trim();
    const lead = /^\s*/.exec(batch.text)?.[0] ?? '';
    const trail = /\s*$/.exec(batch.text)?.[0] ?? '';
    out += body
      ? lead.replace(/[^\n]+$/, '') +
        formatBatch(body, options) +
        (trail.includes('\n') ? trail.replace(/^[^\n]+/, '') : '\n')
      : batch.text;
    pos = batch.startOffset + batch.text.length;
  }
  return out + sql.slice(pos);
}
