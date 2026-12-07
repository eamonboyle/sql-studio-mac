import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CellValue, ColumnInfo } from '@features/query-execution/contracts';
import { writeCsv, type CsvOptions } from './csv';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'csv-test-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const col = (name: string, sqlType: string, ordinal = 0): ColumnInfo => ({ ordinal, name, sqlType });
const base: CsvOptions = { delimiter: ',', includeHeaders: true, bom: false };

/** Tiny RFC 4180 parser for read-back. */
function parseCsv(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === delimiter || c === '\n' || (c === '\r' && text[i + 1] === '\n')) {
      row.push(field);
      field = '';
      if (c !== delimiter) {
        if (c === '\r') i++;
        rows.push(row);
        row = [];
      }
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

async function exportCsv(columns: ColumnInfo[], rows: CellValue[][], options: Partial<CsvOptions> = {}) {
  const file = join(dir, 'out.csv');
  const res = await writeCsv(file, { columns, rows }, { ...base, ...options });
  const buf = await readFile(file);
  return { res, buf, text: buf.toString('utf8') };
}

describe('writeCsv', () => {
  it('escapes delimiters, quotes, newlines and preserves unicode', async () => {
    const rows: CellValue[][] = [
      ['a,b', 'say "hi"', 'line1\nline2'],
      ['cr\r\nlf', 'tab\there', '😀 日本語 مرحبا'],
    ];
    const { text, res, buf } = await exportCsv(
      [col('c1', 'nvarchar'), col('c2', 'nvarchar'), col('c3', 'nvarchar')],
      rows,
    );
    expect(parseCsv(text)).toEqual([['c1', 'c2', 'c3'], ...rows]);
    expect(text).toContain('"say ""hi"""');
    expect(text.endsWith('\r\n')).toBe(true);
    expect(res).toEqual({ rowsWritten: 2, bytes: buf.length });
  });

  it('writes NULL as empty or custom text, booleans as 1/0, numbers verbatim', async () => {
    const cols = [col('a', 'int'), col('b', 'nvarchar'), col('c', 'bit')];
    const rows: CellValue[][] = [
      [null, null, true],
      [1.5, 'x', false],
    ];
    expect(parseCsv((await exportCsv(cols, rows)).text)).toEqual([
      ['a', 'b', 'c'],
      ['', '', '1'],
      ['1.5', 'x', '0'],
    ]);
    expect(parseCsv((await exportCsv(cols, rows, { nullAs: 'NULL' })).text)[1]).toEqual(['NULL', 'NULL', '1']);
  });

  it('BOM toggle', async () => {
    expect((await exportCsv([col('a', 'int')], [[1]], { bom: true })).buf.subarray(0, 3)).toEqual(
      Buffer.from([0xef, 0xbb, 0xbf]),
    );
    expect((await exportCsv([col('a', 'int')], [[1]], { bom: false })).buf[0]).toBe('a'.charCodeAt(0));
  });

  it('headers off, delimiters and LF line ending', async () => {
    const { text } = await exportCsv([col('a', 'int'), col('b', 'nvarchar')], [[1, 'x;y']], {
      delimiter: ';',
      includeHeaders: false,
      lineEnding: '\n',
    });
    expect(text).toBe('1;"x;y"\n');
    expect((await exportCsv([col('a', 'nvarchar')], [['a|b']], { delimiter: '|' })).text).toBe('a\r\n"a|b"\r\n');
    expect((await exportCsv([col('a', 'nvarchar')], [['t\tb']], { delimiter: '\t' })).text).toBe('a\r\n"t\tb"\r\n');
  });

  it('formula protection: text cells prefixed, numeric columns and non-strings untouched', async () => {
    const cols = [col('t', 'nvarchar'), col('d', 'decimal'), col('i', 'int')];
    const rows: CellValue[][] = [
      ['=1+1', '-1.5', -3],
      ['+cmd', '-0.25', 4],
      ['@SUM(A1)', '1', 5],
      ['-x', '1', 5],
      ['\tTab', '1', 5],
      ['\rCR', '1', 5],
      ['safe=', '1', 5],
    ];
    const parsed = parseCsv((await exportCsv(cols, rows)).text);
    expect(parsed.slice(1).map((r) => r[0])).toEqual([
      "'=1+1",
      "'+cmd",
      "'@SUM(A1)",
      "'-x",
      "'\tTab",
      "'\rCR",
      'safe=',
    ]);
    expect(parsed[1]!.slice(1)).toEqual(['-1.5', '-3']);
    expect(parsed[2]![1]).toBe('-0.25');
  });

  it('formula protection off', async () => {
    const { text } = await exportCsv([col('t', 'nvarchar')], [['=1+1']], { formulaProtection: false });
    expect(parseCsv(text)[1]).toEqual(['=1+1']);
  });

  it('preserves decimal precision strings and duplicate/empty column names in order', async () => {
    const cols = [col('x', 'decimal', 0), col('x', 'bigint', 1), col('', 'nvarchar', 2)];
    const rows: CellValue[][] = [['12345678901234567890.123456789', '9223372036854775807', 'z']];
    expect(parseCsv((await exportCsv(cols, rows)).text)).toEqual([['x', 'x', ''], ...rows]);
  });

  it('pads short rows and streams async chunks with progress', async () => {
    async function* gen() {
      for (let i = 0; i < 5; i++) yield Array.from({ length: 1000 }, (_, j): CellValue[] => [i * 1000 + j]);
    }
    const file = join(dir, 'big.csv');
    const progress: number[] = [];
    const res = await writeCsv(file, { columns: [col('n', 'int'), col('m', 'int')], rows: gen() }, base, (p) =>
      progress.push(p.rowsWritten),
    );
    expect(res.rowsWritten).toBe(5000);
    expect(progress).toEqual([1000, 2000, 3000, 4000, 5000]);
    const parsed = parseCsv(await readFile(file, 'utf8'));
    expect(parsed).toHaveLength(5001);
    expect(parsed[5000]).toEqual(['4999', '']);
  });

  it('overwrites an existing file atomically', async () => {
    const file = join(dir, 'out.csv');
    await writeFile(file, 'old');
    await writeCsv(file, { columns: [col('a', 'int')], rows: [[1]] }, base);
    expect(await readFile(file, 'utf8')).toBe('a\r\n1\r\n');
    expect(await readdir(dir)).toEqual(['out.csv']);
  });

  it('abort mid-stream leaves neither destination nor temp file', async () => {
    const ac = new AbortController();
    async function* gen() {
      yield [[1], [2]] as CellValue[][];
      ac.abort();
      yield [[3]] as CellValue[][];
    }
    const file = join(dir, 'out.csv');
    await expect(
      writeCsv(file, { columns: [col('a', 'int')], rows: gen() }, base, undefined, ac.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(await readdir(dir)).toEqual([]);
  });

  it('abort before start and source failure leave no file; an existing destination is kept', async () => {
    const file = join(dir, 'out.csv');
    await writeFile(file, 'keep');
    const ac = new AbortController();
    ac.abort();
    await expect(
      writeCsv(file, { columns: [col('a', 'int')], rows: [[1]] }, base, undefined, ac.signal),
    ).rejects.toThrow();
    async function* bad(): AsyncGenerator<CellValue[][]> {
      yield [[1]];
      throw new Error('source died');
    }
    await expect(writeCsv(file, { columns: [col('a', 'int')], rows: bad() }, base)).rejects.toThrow('source died');
    expect(await readFile(file, 'utf8')).toBe('keep');
    expect(await readdir(dir)).toEqual(['out.csv']);
  });

  it('fails cleanly when the destination directory does not exist', async () => {
    await expect(
      writeCsv(join(dir, 'nope', 'x.csv'), { columns: [col('a', 'int')], rows: [[1]] }, base),
    ).rejects.toThrow();
  });
});
