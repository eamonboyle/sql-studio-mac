/**
 * Pretty-printing for the value inspector. Formatting never changes literal values: JSON is
 * re-indented by scanning tokens (no JSON.parse round trip, so 12345678901234567890.1 keeps every
 * digit); XML is re-indented tag by tag. Both return null when the text is not valid.
 */

export type ValueFormat = 'json' | 'xml' | 'text';

export function detectFormat(text: string): ValueFormat {
  const t = text.trimStart();
  if ((t.startsWith('{') || t.startsWith('[')) && isValidJson(text)) return 'json';
  if (t.startsWith('<') && formatXml(text) !== null) return 'xml';
  return 'text';
}

function isValidJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

export function formatJson(text: string, indent = '  '): string | null {
  if (!isValidJson(text)) return null;
  let out = '';
  let depth = 0;
  let inString = false;
  const newline = () => `\n${indent.repeat(depth)}`;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      out += ch;
      if (ch === '\\') out += text[++i] ?? '';
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') continue;
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '{' || ch === '[') {
      // Keep empty containers on one line.
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j]!)) j++;
      const close = ch === '{' ? '}' : ']';
      if (text[j] === close) {
        out += ch + close;
        i = j;
      } else {
        depth++;
        out += ch + newline();
      }
    } else if (ch === '}' || ch === ']') {
      depth--;
      out += newline() + ch;
    } else if (ch === ',') {
      out += `,${newline()}`;
    } else if (ch === ':') {
      out += ': ';
    } else {
      out += ch;
    }
  }
  return out;
}

// Tags skip quoted attribute values: '>' is legal inside them.
const XML_TOKEN =
  /(<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<![^>]*>|<\/?(?:[^>"']|"[^"]*"|'[^']*')+>)/g;

export function formatXml(text: string, indent = '  '): string | null {
  if (typeof DOMParser !== 'undefined') {
    // SQL Server xml may be a fragment (several roots): wrap before validating.
    const doc = new DOMParser().parseFromString(
      `<root>${text.replace(/^\s*<\?xml[^>]*\?>/, '')}</root>`,
      'application/xml',
    );
    if (doc.getElementsByTagName('parsererror').length > 0) return null;
  }
  const parts = text.split(XML_TOKEN).filter((p) => p.trim() !== '');
  if (parts.length === 0) return null;
  const lines: string[] = [];
  let depth = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const isTag = part.startsWith('<');
    if (isTag && part.startsWith('</')) {
      depth = Math.max(0, depth - 1);
      lines.push(indent.repeat(depth) + part);
    } else if (isTag && !part.startsWith('<!') && !part.startsWith('<?') && !part.endsWith('/>')) {
      // <a>text</a> stays on one line.
      const next = parts[i + 1];
      const after = parts[i + 2];
      if (next !== undefined && !next.startsWith('<') && after?.startsWith('</')) {
        lines.push(indent.repeat(depth) + part + next.trim() + after);
        i += 2;
      } else {
        lines.push(indent.repeat(depth) + part);
        depth++;
      }
    } else {
      lines.push(indent.repeat(depth) + (isTag ? part : part.trim()));
    }
  }
  return lines.join('\n');
}
