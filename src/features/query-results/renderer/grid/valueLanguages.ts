/**
 * Syntax colouring for the value inspector. XML uses Monaco's bundled Monarch grammar (no worker).
 * JSON gets a small Monarch tokenizer here instead of Monaco's JSON language service, which needs
 * its own worker; only colours are wanted for a read-only view.
 */
import 'monaco-editor/languages/definitions/xml/register';
import { monaco } from '@features/query-editor/renderer';

export const JSON_LANGUAGE_ID = 'json';

let registered = false;

/** Registers the JSON grammar once; called when an inspector editor is created (keeps import side-effect free). */
export function ensureValueLanguages(): void {
  if (registered) return;
  registered = true;
  if (!monaco.languages.getLanguages().some((l) => l.id === JSON_LANGUAGE_ID)) {
    monaco.languages.register({ id: JSON_LANGUAGE_ID, extensions: ['.json'], aliases: ['JSON', 'json'] });
  }

  monaco.languages.setMonarchTokensProvider(JSON_LANGUAGE_ID, {
    tokenizer: {
      root: [
        [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'predefined'],
        [/"(?:[^"\\]|\\.)*"/, 'string'],
        [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
        [/\b(?:true|false|null)\b/, 'keyword'],
        [/[{}[\],:]/, 'delimiter'],
      ],
    },
  });
}

export function languageFor(format: 'json' | 'xml' | 'text'): string {
  return format === 'text' ? 'plaintext' : format;
}
