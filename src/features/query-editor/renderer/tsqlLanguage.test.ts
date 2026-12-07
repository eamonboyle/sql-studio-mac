// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import type * as Monaco from 'monaco-editor/editor';
import { TSQL_LANGUAGE_ID, tsqlConfiguration, tsqlMonarch } from './tsqlLanguage';

let monaco: typeof Monaco;

beforeAll(async () => {
  // jsdom lacks matchMedia, which Monaco's theme service reads on startup.
  window.matchMedia ??= (query: string) =>
    ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
  monaco = await import('monaco-editor/editor');
  monaco.languages.register({ id: TSQL_LANGUAGE_ID });
  monaco.languages.setLanguageConfiguration(TSQL_LANGUAGE_ID, tsqlConfiguration);
  monaco.languages.setMonarchTokensProvider(TSQL_LANGUAGE_ID, tsqlMonarch);
});

/** [text, tokenType] pairs per line, whitespace tokens dropped. */
function tokens(sql: string): Array<Array<[string, string]>> {
  const lines = sql.split('\n');
  return monaco.editor
    .tokenize(sql, TSQL_LANGUAGE_ID)
    .map((lineTokens, i) =>
      lineTokens
        .map(
          (t, j) =>
            [
              lines[i]!.slice(t.offset, lineTokens[j + 1]?.offset ?? lines[i]!.length),
              t.type.replace(/\.tsql$/, ''),
            ] as [string, string],
        )
        .filter(([text, type]) => type !== 'white' && text.trim() !== ''),
    );
}

describe('tsql tokenizer', () => {
  it('marks GO lines as batch separators but not GO inside text', () => {
    const [go, goCount, goComment, notGo] = tokens('GO\n  go 5\nGO -- next\nSELECT go_col');
    expect(go).toEqual([['GO', 'keyword.batch']]);
    expect(goCount).toEqual([['  go 5', 'keyword.batch']]);
    expect(goComment).toEqual([
      ['GO ', 'keyword.batch'],
      ['-- next', 'comment'],
    ]);
    expect(notGo).toEqual([
      ['SELECT', 'keyword'],
      ['go_col', 'identifier'],
    ]);
  });

  it('reads [bracketed] identifiers with ]] escapes as one identifier', () => {
    const [line] = tokens('SELECT [Order Details]]x] FROM [dbo].[t]');
    expect(line).toContainEqual(['Order Details]]x', 'identifier']);
    expect(line?.filter(([, type]) => type === 'keyword').map(([t]) => t)).toEqual(['SELECT', 'FROM']);
  });

  it("reads N'unicode' strings with '' escapes", () => {
    const [line] = tokens("SELECT N'it''s', 'x'");
    expect(line).toEqual([
      ['SELECT', 'keyword'],
      ["N'it", 'string'],
      ["''", 'string.escape'],
      ["s'", 'string'],
      [',', 'delimiter'],
      ["'x'", 'string'],
    ]);
  });

  it('nests block comments', () => {
    const lines = tokens('/* a /* b */ still\ncomment */ SELECT');
    expect(lines[0]!.every(([, type]) => type === 'comment')).toBe(true);
    expect(lines[1]).toEqual([
      ['comment */', 'comment'],
      ['SELECT', 'keyword'],
    ]);
  });

  it('classifies variables, system functions, temp tables, types and functions', () => {
    const [line] = tokens('DECLARE @id INT = @@ROWCOUNT; SELECT COUNT(*) FROM #t JOIN ##g');
    expect(line).toEqual(
      expect.arrayContaining([
        ['@id', 'variable'],
        ['INT', 'type'],
        ['@@ROWCOUNT', 'predefined'],
        ['COUNT', 'predefined'],
        ['#t', 'identifier.temp'],
        ['##g', 'identifier.temp'],
      ]),
    );
  });
});
