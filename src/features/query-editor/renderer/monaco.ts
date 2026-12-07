/**
 * Local Monaco bundle. NO CDN: the editor core, our T-SQL grammar ('tsql', tsqlLanguage.ts) and
 * the editor worker are all bundled by Vite. Import `monaco` from here, never from
 * 'monaco-editor' directly, so every editor gets the same environment, language and themes.
 *
 * Only 'tsql' is registered (the full 'monaco-editor' entry would pull in ~80 languages and the
 * TS/CSS/HTML/JSON workers).
 */
import * as monaco from 'monaco-editor/editor';
import 'monaco-editor/features/register.all';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import { TSQL_LANGUAGE_ID, tsqlConfiguration, tsqlMonarch } from './tsqlLanguage';

declare global {
  var MonacoEnvironment: monaco.Environment | undefined;
}

globalThis.MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

monaco.languages.register({ id: TSQL_LANGUAGE_ID, extensions: ['.sql'], aliases: ['T-SQL', 'tsql', 'sql'] });
monaco.languages.setLanguageConfiguration(TSQL_LANGUAGE_ID, tsqlConfiguration);
monaco.languages.setMonarchTokensProvider(TSQL_LANGUAGE_ID, tsqlMonarch);

export { monaco, TSQL_LANGUAGE_ID };

/** Language id for read-only SQL views (definitions, history). Same grammar as the editor. */
export const SQL_LANGUAGE_ID = TSQL_LANGUAGE_ID;
export const MONACO_THEME = { dark: 'sqlstudio-dark', light: 'sqlstudio-light' } as const;

/**
 * Confusable/invisible characters are flagged in code only: N'Open – shipping' or a comment with
 * an en dash is legitimate text and must not look like an error.
 */
export const SQL_UNICODE_HIGHLIGHT = Object.freeze({
  ambiguousCharacters: true,
  invisibleCharacters: true,
  nonBasicASCII: false,
  includeStrings: false,
  includeComments: false,
} as const);

/** Reads a CSS custom property from :root as a Monaco color ('#rrggbb' or '#rrggbbaa'). */
function token(name: string): string {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return toHex(raw);
}

function toHex(value: string): string {
  if (value.startsWith('#')) return value.length === 4 ? `#${[...value.slice(1)].map((c) => c + c).join('')}` : value;
  const m = /rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:\s*[/,]\s*([\d.]+))?\s*\)/.exec(value);
  if (!m) return '#000000';
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  const alpha = m[4] !== undefined ? hex(Math.round(Number(m[4]) * 255)) : '';
  return `#${hex(Number(m[1]))}${hex(Number(m[2]))}${hex(Number(m[3]))}${alpha}`;
}

const bare = (hex: string) => hex.replace('#', '');

function sqlRules(entries: Array<[name: string, cssVar: string, fontStyle?: string]>): monaco.editor.ITokenThemeRule[] {
  return entries.flatMap(([name, cssVar, fontStyle]) => {
    const rule = { foreground: bare(token(cssVar)), ...(fontStyle ? { fontStyle } : {}) };
    return [
      { token: name, ...rule },
      { token: `${name}.tsql`, ...rule },
    ];
  });
}

/**
 * (Re)defines the SQL Studio Monaco theme for the CURRENT data-theme from tokens.css.
 * Call after <html data-theme> changes, then monaco.editor.setTheme(MONACO_THEME[theme]).
 */
export function defineMonacoTheme(theme: 'dark' | 'light'): string {
  const name = MONACO_THEME[theme];
  monaco.editor.defineTheme(name, {
    base: theme === 'dark' ? 'vs-dark' : 'vs',
    inherit: true,
    // Rules are declared for both the generic and the '.tsql'-suffixed token so base-theme
    // language-specific rules can never win.
    rules: [
      { token: '', foreground: bare(token('--text-primary')) },
      ...sqlRules([
        ['keyword', '--syntax-keyword'],
        // GO separates batches: same hue as keywords, bold so batch boundaries stand out.
        ['keyword.batch', '--syntax-keyword', 'bold'],
        ['type', '--syntax-keyword'],
        ['predefined', '--syntax-predefined'],
        ['string', '--syntax-string'],
        ['string.escape', '--syntax-string'],
        ['number', '--syntax-number'],
        ['number.hex', '--syntax-number'],
        ['comment', '--syntax-comment', 'italic'],
        ['operator', '--syntax-operator'],
        ['delimiter', '--syntax-delimiter'],
        ['delimiter.parenthesis', '--syntax-delimiter'],
        ['delimiter.square', '--syntax-delimiter'],
        ['identifier', '--text-primary'],
        ['identifier.quote', '--syntax-delimiter'],
        ['identifier.temp', '--text-primary', 'italic'],
        ['variable', '--text-primary'],
      ]),
    ],
    colors: {
      'editor.background': token('--bg-app'),
      'editor.foreground': token('--text-primary'),
      'editor.lineHighlightBackground': token('--editor-line-highlight'),
      'editor.lineHighlightBorder': '#00000000',
      'editor.selectionBackground': token('--editor-selection'),
      'editor.inactiveSelectionBackground': token('--bg-selected'),
      'editorCursor.foreground': token('--accent'),
      'editorLineNumber.foreground': token('--text-disabled'),
      'editorLineNumber.activeForeground': token('--text-secondary'),
      'editorIndentGuide.background1': token('--border-subtle'),
      'editorIndentGuide.activeBackground1': token('--border-default'),
      'editorWidget.background': token('--bg-raised'),
      'editorWidget.border': token('--border-default'),
      'editorSuggestWidget.background': token('--bg-raised'),
      'editorSuggestWidget.border': token('--border-default'),
      'editorSuggestWidget.selectedBackground': token('--bg-selected-strong'),
      'input.background': token('--bg-input'),
      'input.border': token('--border-default'),
      focusBorder: token('--focus-ring'),
      'scrollbarSlider.background': token('--scrollbar-thumb'),
      'scrollbarSlider.hoverBackground': token('--scrollbar-thumb-hover'),
      'scrollbarSlider.activeBackground': token('--scrollbar-thumb-hover'),
      'editorGutter.background': token('--bg-app'),
      'editorBracketMatch.background': token('--bg-selected'),
      // Restraint: no rainbow brackets; pairs keep the delimiter colour (matching still highlights).
      ...Object.fromEntries(
        [1, 2, 3, 4, 5, 6].map((n) => [`editorBracketHighlight.foreground${n}`, token('--syntax-delimiter')]),
      ),
      'editorBracketHighlight.unexpectedBracket.foreground': token('--error'),
      'editorBracketMatch.border': token('--border-strong'),
    },
  });
  return name;
}
