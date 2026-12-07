import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CellValue, ColumnInfo } from '@features/query-execution/contracts';
import { sanitizeSheetName, toExcelValue, writeXlsx, XLSX_MAX_CELL_CHARS, XLSX_MAX_ROWS } from './xlsx';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'xlsx-test-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const col = (name: string, sqlType: string, ordinal = 0, scale?: number): ColumnInfo => ({
  ordinal,
  name,
  sqlType,
  scale,
});

async function read(file: string) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  return wb;
}

describe('toExcelValue', () => {
  it.each([
    [5, 'int', 5],
    ['7', 'smallint', 7],
    ['123456789012345', 'bigint', 123456789012345],
    ['9223372036854775807', 'bigint', '9223372036854775807'],
    ['12345678901234.5678', 'decimal', '12345678901234.5678'],
    ['-1.50', 'decimal', -1.5],
    ['1234567890123456', 'numeric', '1234567890123456'],
    ['100000000000000000000', 'decimal', '100000000000000000000'],
    ['19.9900', 'money', 19.99],
    ['922337203685477.5807', 'money', '922337203685477.5807'],
    ['-214748.3648', 'smallmoney', -214748.3648],
    ['12345678901234567890.1234567890', 'decimal', '12345678901234567890.1234567890'],
    ['0.0000000001', 'decimal', 1e-10],
    ['0.000000000000000123', 'decimal', '0.000000000000000123'],
    ['-0.000000000000001000', 'decimal', -1e-15],
    ['2024-02-29 23:59:59.1234567 -08:00', 'datetimeoffset', '2024-02-29 23:59:59.1234567 -08:00'],
    [1.5, 'float', 1.5],
    [true, 'bit', true],
    [0, 'bit', false],
    ['2024-01-02T03:04:05.1234567', 'datetime2', '2024-01-02T03:04:05.1234567'],
    ['0xDEADBEEF', 'varbinary', '0xDEADBEEF'],
    ['=1+1', 'nvarchar', '=1+1'],
    [null, 'int', null],
    ['abc', 'int', 'abc'],
  ] as Array<[CellValue, string, unknown]>)('%j as %s', (v, t, out) => expect(toExcelValue(v, t)).toBe(out));
});

describe('sanitizeSheetName', () => {
  it('strips illegal chars, limits length, dedupes and avoids History', () => {
    const used = new Set<string>();
    expect(sanitizeSheetName('a[b]:c*d?e/f\\g', used)).toBe('abcdefg');
    expect(sanitizeSheetName("'quoted'", used)).toBe('quoted');
    expect(sanitizeSheetName('ABCDEFG', used)).toBe('ABCDEFG (2)');
    expect(sanitizeSheetName('History', used)).toBe('History (2)');
    expect(sanitizeSheetName('', used)).toBe('Sheet');
    const long = sanitizeSheetName('x'.repeat(40), used);
    expect(long).toHaveLength(31);
    expect(sanitizeSheetName('x'.repeat(40), used)).toMatch(/ \(2\)$/);
    expect(sanitizeSheetName('x'.repeat(40), used)).toHaveLength(31);
  });
});

describe('writeXlsx', () => {
  it('writes types, header formatting, freeze, autofilter and widths', async () => {
    const file = join(dir, 'a.xlsx');
    const cols = [
      col('Id', 'int'),
      col('Name', 'nvarchar', 1),
      col('Amt', 'decimal', 2, 2),
      col('Big', 'bigint', 3),
      col('On', 'bit', 4),
      col('When', 'datetime2', 5),
      col('Bin', 'varbinary', 6),
    ];
    const rows: CellValue[][] = [
      [1, 'Ada 😀 日本語 مرحبا', '10.50', '9223372036854775807', true, '2024-01-02T03:04:05.1234567', '0xCAFE'],
      [null, '=HYPERLINK("x")', '-3', '12', false, null, null],
    ];
    const res = await writeXlsx(file, [{ name: 'Results', columns: cols, rows }]);
    expect(res).toMatchObject({ rowsWritten: 2, sheetNames: ['Results'], truncatedCells: 0 });
    expect(await readdir(dir)).toEqual(['a.xlsx']);

    const ws = (await read(file)).getWorksheet('Results')!;
    expect(ws.getRow(1).values).toEqual([undefined, 'Id', 'Name', 'Amt', 'Big', 'On', 'When', 'Bin']);
    expect(ws.getRow(1).getCell(1).font?.bold).toBe(true);
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    expect(ws.autoFilter).toBe('A1:G1');
    expect(ws.getColumn(2).width).toBeGreaterThan(8);
    const r2 = ws.getRow(2);
    expect(r2.getCell(1).value).toBe(1);
    expect(r2.getCell(2).value).toBe('Ada 😀 日本語 مرحبا');
    expect(r2.getCell(3).value).toBe(10.5);
    expect(r2.getCell(3).numFmt).toBe('0.00');
    expect(r2.getCell(4).value).toBe('9223372036854775807');
    expect(r2.getCell(5).value).toBe(true);
    expect(r2.getCell(6).value).toBe('2024-01-02T03:04:05.1234567');
    expect(r2.getCell(7).value).toBe('0xCAFE');
    const r3 = ws.getRow(3);
    expect(r3.getCell(1).value).toBeNull();
    expect(r3.getCell(2).value).toBe('=HYPERLINK("x")');
    expect(r3.getCell(2).type).toBe(ExcelJS.ValueType.String);
    expect(r3.getCell(3).value).toBe(-3);
    expect(r3.getCell(5).value).toBe(false);
  });

  it('formats exact money/decimal strings: numbers with 4/scale places, text beyond 15 digits', async () => {
    const file = join(dir, 'money.xlsx');
    const cols = [col('m', 'money'), col('d', 'decimal', 1, 10)];
    await writeXlsx(file, [
      {
        name: 'R',
        columns: cols,
        rows: [
          ['19.9900', '0.0000000001'],
          ['922337203685477.5807', '12345678901234567890.1234567890'],
        ],
      },
    ]);
    const ws = (await read(file)).getWorksheet('R')!;
    expect(ws.getRow(2).getCell(1)).toMatchObject({ value: 19.99, numFmt: '0.0000' });
    expect(ws.getRow(2).getCell(2)).toMatchObject({ value: 1e-10, numFmt: '0.0000000000' });
    expect(ws.getRow(3).getCell(1).value).toBe('922337203685477.5807');
    expect(ws.getRow(3).getCell(2).value).toBe('12345678901234567890.1234567890');
  });

  it('keeps duplicate column names in order and dedupes multiple sheet names', async () => {
    const file = join(dir, 'm.xlsx');
    const cols = [col('x', 'int'), col('x', 'nvarchar', 1)];
    const res = await writeXlsx(file, [
      { name: 'Result: 1', columns: cols, rows: [[1, 'a']] },
      { name: 'Result 1', columns: cols, rows: [[2, 'b']], truncated: true },
      { name: 'History', columns: [], rows: [] },
    ]);
    expect(res.sheetNames).toEqual(['Result 1', 'Result 1 (2)', 'History (2)']);
    expect(res.truncatedSheets).toEqual(['Result 1 (2)']);
    const wb = await read(file);
    expect(wb.worksheets.map((w) => w.name)).toEqual(res.sheetNames);
    expect(wb.getWorksheet('Result 1 (2)')!.getRow(1).values).toEqual([undefined, 'x', 'x']);
    expect(wb.getWorksheet('Result 1 (2)')!.getRow(2).values).toEqual([undefined, 2, 'b']);
  });

  it('streams more rows than the width sample, from async chunks', async () => {
    async function* gen() {
      for (let i = 0; i < 3; i++) yield Array.from({ length: 150 }, (_, j): CellValue[] => [i * 150 + j]);
    }
    const file = join(dir, 's.xlsx');
    const progress: number[] = [];
    const res = await writeXlsx(file, [{ name: 'S', columns: [col('n', 'int')], rows: gen() }], (p) =>
      progress.push(p.rowsWritten),
    );
    expect(res.rowsWritten).toBe(450);
    expect(progress.at(-1)).toBe(450);
    const ws = (await read(file)).getWorksheet('S')!;
    expect(ws.rowCount).toBe(451);
    expect(ws.getRow(451).getCell(1).value).toBe(449);
  });

  it('truncates cells over the Excel limit and strips nothing else', async () => {
    const file = join(dir, 't.xlsx');
    const res = await writeXlsx(file, [
      { name: 'T', columns: [col('s', 'nvarchar')], rows: [['y'.repeat(XLSX_MAX_CELL_CHARS + 10)]] },
    ]);
    expect(res.truncatedCells).toBe(1);
    expect(String((await read(file)).getWorksheet('T')!.getCell('A2').value)).toHaveLength(XLSX_MAX_CELL_CHARS);
  });

  it('keeps control characters and literal _xHHHH_ text exactly (OOXML _xHHHH_ escapes)', async () => {
    const file = join(dir, 'c.xlsx');
    const texts = ['a\u0001b\u0008c\u001fd\u007f', 'tab\tnew\nline', 'literal _x0041_ and _x00af_', 'plain'];
    await writeXlsx(file, [{ name: 'C', columns: [col('s', 'nvarchar')], rows: texts.map((t) => [t]) }]);
    const ws = (await read(file)).getWorksheet('C')!;
    expect(texts.map((_t, i) => ws.getCell(`A${i + 2}`).text)).toEqual(texts);
    expect(ws.getCell('A5').value).toBe('plain');
  });

  it('writes decimals with non-zero digits beyond 15 places as exact text, not a rounded number', async () => {
    const file = join(dir, 'd.xlsx');
    const decimal: ColumnInfo = { ordinal: 0, name: 'd', sqlType: 'decimal', precision: 38, scale: 18 };
    await writeXlsx(file, [
      { name: 'D', columns: [decimal], rows: [['0.000000000000000123'], ['1.500000000000000000']] },
    ]);
    const ws = (await read(file)).getWorksheet('D')!;
    expect(ws.getCell('A2').value).toBe('0.000000000000000123');
    expect(ws.getCell('A3').value).toBe(1.5);
  });

  it('refuses too many rows (array up front and streamed) and too many columns, leaving no file', async () => {
    const file = join(dir, 'x.xlsx');
    const tooMany = new Array<CellValue[]>(XLSX_MAX_ROWS);
    await expect(writeXlsx(file, [{ name: 'T', columns: [col('a', 'int')], rows: tooMany }])).rejects.toThrow(
      /1,048,576 rows/,
    );
    const cols = Array.from({ length: 16_385 }, (_, i) => col(`c${i}`, 'int', i));
    await expect(writeXlsx(file, [{ name: 'T', columns: cols, rows: [] }])).rejects.toThrow(/16,384/);
    expect(await readdir(dir)).toEqual([]);
  });

  it('refuses a streamed result over the row limit', async () => {
    async function* gen() {
      const chunk: CellValue[][] = Array.from({ length: 100_000 }, () => [1]);
      for (let i = 0; i < 11; i++) yield chunk;
    }
    const file = join(dir, 'x.xlsx');
    await expect(writeXlsx(file, [{ name: 'T', columns: [col('a', 'int')], rows: gen() }])).rejects.toThrow(
      /more than 1,048,575 data rows/,
    );
    expect(await readdir(dir)).toEqual([]);
  }, 60_000);

  it('abort leaves no file and keeps an existing destination', async () => {
    const file = join(dir, 'x.xlsx');
    await writeFile(file, 'keep');
    const ac = new AbortController();
    async function* gen() {
      yield [[1], [2]] as CellValue[][];
      ac.abort();
      yield [[3]] as CellValue[][];
    }
    await expect(
      writeXlsx(file, [{ name: 'T', columns: [col('a', 'int')], rows: gen() }], undefined, ac.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    await new Promise((r) => setTimeout(r, 50));
    expect(await readdir(dir)).toEqual(['x.xlsx']);
  });

  it('rejects an empty sheet list', async () => {
    await expect(writeXlsx(join(dir, 'e.xlsx'), [])).rejects.toThrow(/no result sets/);
  });
});
