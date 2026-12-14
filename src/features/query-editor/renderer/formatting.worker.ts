import { formatSql, type FormattingOptions } from './formatting';

export interface FormatRequest {
  sql: string;
  options: FormattingOptions;
}

export type FormatResult = { text: string } | { error: string };

self.onmessage = ({ data }: MessageEvent<FormatRequest>) => {
  let result: FormatResult;
  try {
    result = { text: formatSql(data.sql, data.options) };
  } catch (err) {
    result = { error: err instanceof Error ? err.message : 'Invalid SQL.' };
  }
  self.postMessage(result);
};
