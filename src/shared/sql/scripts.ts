/**
 * Script generators ("Script as..."). They only return SQL text; nothing here is ever executed.
 *
 * Placeholder style: SSMS template parameters `<name, type, >`. They are readable and, crucially, a syntax
 * error until edited, so an un-edited script can never run. UPDATE without a primary key gets
 * `WHERE <search condition>` for the same reason (prevents an accidental full-table update).
 */
import { qualifiedName, quoteIdentifier } from './identifiers';
import type { ColumnMeta, ObjectRef, ParamMeta } from './types';

const BYTE_LENGTH_TYPES = new Set(['char', 'varchar', 'binary', 'varbinary']);
const CHAR_LENGTH_TYPES = new Set(['nchar', 'nvarchar']);
const SCALE_ONLY_TYPES = new Set(['datetime2', 'time', 'datetimeoffset']);

type TypeInfo = Pick<ColumnMeta, 'typeName' | 'maxLength' | 'precision' | 'scale'>;

/** Renders a sys.types based column/parameter type, e.g. nvarchar(50), decimal(18,4), varbinary(max). */
export function formatSqlType(col: TypeInfo): string {
  const t = col.typeName.toLowerCase();
  if (BYTE_LENGTH_TYPES.has(t)) return `${t}(${col.maxLength === -1 ? 'max' : col.maxLength})`;
  if (CHAR_LENGTH_TYPES.has(t)) return `${t}(${col.maxLength === -1 ? 'max' : col.maxLength / 2})`;
  if (t === 'decimal' || t === 'numeric') return `${t}(${col.precision},${col.scale})`;
  if (SCALE_ONLY_TYPES.has(t)) return `${t}(${col.scale})`;
  if (t === 'float' && col.precision !== 53 && col.precision > 0) return `float(${col.precision})`;
  return t;
}

export function objectName(obj: ObjectRef): string {
  return qualifiedName(obj.schema, obj.name, obj.database);
}

function placeholder(name: string, type: string): string {
  return `<${name.replace(/[,<>]/g, '_')}, ${type}, >`;
}

const isWritable = (c: ColumnMeta): boolean =>
  !c.isIdentity &&
  !c.isComputed &&
  c.typeName.toLowerCase() !== 'timestamp' &&
  c.typeName.toLowerCase() !== 'rowversion';

export function scriptSelectTop(obj: ObjectRef, columns: ColumnMeta[], n: number): string {
  const top = Math.max(1, Math.floor(n));
  const cols = columns.length > 0 ? columns.map((c) => quoteIdentifier(c.name)).join(', ') : '*';
  return `SELECT TOP (${top}) ${cols}\nFROM ${objectName(obj)};\n`;
}

export function scriptInsert(obj: ObjectRef, columns: ColumnMeta[]): string {
  const cols = columns.filter(isWritable);
  if (cols.length === 0) return `INSERT INTO ${objectName(obj)}\nDEFAULT VALUES;\n`;
  const names = cols.map((c) => quoteIdentifier(c.name)).join(', ');
  const values = cols.map((c) => placeholder(c.name, formatSqlType(c))).join(', ');
  return `INSERT INTO ${objectName(obj)} (${names})\nVALUES (${values});\n`;
}

export function scriptUpdate(obj: ObjectRef, columns: ColumnMeta[], pkColumns: string[]): string {
  const cols = columns.filter(isWritable);
  const set = cols.length
    ? cols.map((c) => `    ${quoteIdentifier(c.name)} = ${placeholder(c.name, formatSqlType(c))}`).join(',\n')
    : '    <column = value>';
  const byName = new Map(columns.map((c) => [c.name, c]));
  const where =
    pkColumns.length > 0
      ? pkColumns
          .map((pk) => {
            const meta = byName.get(pk);
            return `${quoteIdentifier(pk)} = ${placeholder(pk, meta ? formatSqlType(meta) : 'sql_variant')}`;
          })
          .join('\n  AND ')
      : '<search condition>';
  return `UPDATE ${objectName(obj)}\nSET\n${set}\nWHERE ${where};\n`;
}

export function scriptExecute(proc: ObjectRef, params: ParamMeta[]): string {
  const outs = params.filter((p) => p.isOutput);
  const declares = outs.map((p) => `DECLARE ${p.name} ${formatSqlType(p)};\n`).join('');
  const args = params.map((p, i) => {
    const comma = i < params.length - 1 ? ',' : '';
    const value = p.isOutput ? `${p.name} OUTPUT` : placeholder(p.name, formatSqlType(p));
    const note = p.hasDefault ? ' -- optional' : '';
    return `    ${p.name} = ${value}${comma}${note}`;
  });
  const exec = args.length ? `EXEC ${objectName(proc)}\n${args.join('\n')};\n` : `EXEC ${objectName(proc)};\n`;
  const select = outs.length
    ? `SELECT ${outs.map((p) => `${p.name} AS ${quoteIdentifier(p.name)}`).join(', ')};\n`
    : '';
  return `${declares}${exec}${select}`;
}

const DDL_KINDS = new Set(['PROC', 'PROCEDURE', 'FUNCTION', 'VIEW', 'TRIGGER']);

/** Index after whitespace and (nested) comments starting at i. */
function skipTrivia(s: string, i: number): number {
  for (;;) {
    while (i < s.length && /\s/.test(s[i]!)) i++;
    if (s.startsWith('--', i)) {
      const nl = s.indexOf('\n', i);
      i = nl < 0 ? s.length : nl + 1;
    } else if (s.startsWith('/*', i)) {
      let depth = 1;
      i += 2;
      while (i < s.length && depth > 0) {
        if (s.startsWith('/*', i)) {
          depth++;
          i += 2;
        } else if (s.startsWith('*/', i)) {
          depth--;
          i += 2;
        } else i++;
      }
    } else return i;
  }
}

function readWord(s: string, i: number): { word: string; end: number } {
  const m = /^[A-Za-z_]+/.exec(s.slice(i, i + 20));
  return m ? { word: m[0].toUpperCase(), end: i + m[0].length } : { word: '', end: i };
}

/**
 * Replaces the leading `CREATE [OR ALTER] PROC|PROCEDURE|FUNCTION|VIEW|TRIGGER` with `ALTER`, skipping leading
 * comments/whitespace. Only that prefix changes; the rest is returned byte-for-byte. Returned unchanged
 * when the definition doesn't start that way (e.g. already ALTER).
 */
export function scriptAlterFromDefinition(definition: string): string {
  const start = skipTrivia(definition, 0);
  const create = readWord(definition, start);
  if (create.word !== 'CREATE') return definition;
  let i = skipTrivia(definition, create.end);
  let w = readWord(definition, i);
  let replaceEnd = create.end;
  if (w.word === 'OR') {
    const alter = readWord(definition, skipTrivia(definition, w.end));
    if (alter.word !== 'ALTER') return definition;
    const alterStart = skipTrivia(definition, w.end);
    replaceEnd = alterStart + 5;
    i = skipTrivia(definition, replaceEnd);
    w = readWord(definition, i);
  }
  if (!DDL_KINDS.has(w.word)) return definition;
  return `${definition.slice(0, start)}ALTER${definition.slice(replaceEnd)}`;
}
