import { describe, expect, it } from 'vitest';
import type { CellValue, ColumnInfo } from '@features/query-execution/contracts';
import { buildTsv, buildTsvAsync, escapeTsvField, type TsvRequest } from './tsv';
import { compareDecimalStrings, isDecimalString } from './decimal';
import { nextSort, sortBothDirections, sortPermutation } from './sort';
import {
  addCell,
  clampSelection,
  extendSelection,
  moveSelection,
  rowSelectionKey,
  selectAll,
  selectCell,
  selectColumns,
  selectedCellCount,
  selectRows,
  selectionShape,
} from './selection';
import { baseSqlType, columnKind, displaySegments, headerLabel } from './cells';
import { estimateColumnWidth, MAX_INITIAL_COLUMN_WIDTH, MIN_COLUMN_WIDTH } from './widths';
import { findMatches, matchIndexFrom } from './search';
import { detectFormat, formatJson, formatXml } from './format';

const col = (ordinal: number, name: string, sqlType = 'nvarchar'): ColumnInfo => ({ ordinal, name, sqlType });

function tsvRequest(rows: CellValue[][], columns: ColumnInfo[], extra: Partial<TsvRequest> = {}): TsvRequest {
  return {
    columns,
    rowAt: (r) => rows[r]!,
    rows: rows.map((_, i) => i),
    cols: columns.map((_, i) => i),
    ...extra,
  };
}

describe('TSV serialiser', () => {
  it('quotes fields containing tabs, newlines, CR or quotes (Excel rules) and leaves others alone', () => {
    expect(escapeTsvField('plain text')).toBe('plain text');
    expect(escapeTsvField('a\tb')).toBe('"a\tb"');
    expect(escapeTsvField('line1\nline2')).toBe('"line1\nline2"');
    expect(escapeTsvField('cr\rlf')).toBe('"cr\rlf"');
    expect(escapeTsvField('say "hi"')).toBe('"say ""hi"""');
  });

  it('copies NULL as NULL, bit as 1/0, numbers and decimals as delivered, unicode intact', () => {
    const columns = [col(0, 'a'), col(1, 'b', 'bit'), col(2, 'c', 'decimal'), col(3, 'd', 'float'), col(4, 'e')];
    const rows: CellValue[][] = [
      [null, true, '12345678901234567890.1234567890', 0.1, '日本語 🙂 مرحبا'],
      ['NULL', false, '-0.0001', 1e21, ''],
    ];
    expect(buildTsv(tsvRequest(rows, columns))).toBe(
      'NULL\t1\t12345678901234567890.1234567890\t0.1\t日本語 🙂 مرحبا\nNULL\t0\t-0.0001\t1e+21\t',
    );
  });

  it('adds a header line with raw (possibly duplicate or empty) names', () => {
    const columns = [col(0, 'id'), col(1, 'id'), col(2, '')];
    expect(buildTsv(tsvRequest([[1, 2, 'x']], columns, { headers: true }))).toBe('id\tid\t\n1\t2\tx');
  });

  it('emits empty fields for unselected cells inside a non-rectangular selection', () => {
    const columns = [col(0, 'a'), col(1, 'b')];
    const req = tsvRequest(
      [
        ['a1', 'b1'],
        ['a2', 'b2'],
      ],
      columns,
      { isIncluded: (r, c) => r === c },
    );
    expect(buildTsv(req)).toBe('a1\t\n\tb2');
  });

  it('builds the same output in yielding chunks', async () => {
    const columns = [col(0, 'n', 'int'), col(1, 's')];
    const rows: CellValue[][] = Array.from({ length: 1000 }, (_, i) => [i, `v\t${i}`]);
    let yields = 0;
    const progress: number[] = [];
    const text = await buildTsvAsync(tsvRequest(rows, columns, { headers: true }), {
      chunkCells: 100,
      yieldFn: async () => {
        yields++;
      },
      onProgress: (done) => progress.push(done),
    });
    expect(text).toBe(buildTsv(tsvRequest(rows, columns, { headers: true })));
    expect(yields).toBe(19);
    expect(progress.at(-1)).toBe(1000);
  });
});

describe('decimal string comparator', () => {
  it('orders exactly beyond double precision', () => {
    expect(compareDecimalStrings('12345678901234567890.1234567890', '12345678901234567890.1234567891')).toBe(-1);
    expect(compareDecimalStrings('9007199254740993', '9007199254740992')).toBe(1);
  });

  it('handles signs, zeros, leading/trailing zeros and fraction lengths', () => {
    expect(compareDecimalStrings('-1', '1')).toBe(-1);
    expect(compareDecimalStrings('-2.5', '-2.45')).toBe(-1);
    expect(compareDecimalStrings('0.5', '0.45')).toBe(1);
    expect(compareDecimalStrings('007.50', '7.5')).toBe(0);
    expect(compareDecimalStrings('-0.000', '0')).toBe(0);
    expect(compareDecimalStrings('10', '9.999')).toBe(1);
    expect(compareDecimalStrings('.5', '0.5')).toBe(0);
  });

  it('puts non-decimal strings after decimals', () => {
    expect(isDecimalString('1e5')).toBe(false);
    expect(compareDecimalStrings('abc', '1')).toBe(1);
    expect(compareDecimalStrings('1', 'abc')).toBe(-1);
  });
});

describe('sort permutation', () => {
  const apply = (rows: CellValue[][], perm: Uint32Array) => [...perm].map((i) => rows[i]![0]);

  it('sorts datetimeoffset values by instant (like SQL Server), not by their text', () => {
    const rows: CellValue[][] = [
      ['2024-01-01 10:00:00.0000000 +05:00'], // 05:00 UTC
      ['2024-01-01 06:00:00.0000000 +00:00'], // 06:00 UTC
      [null],
      ['2024-01-01 04:30:00.0000001 -00:30'], // 05:00:00.0000001 UTC
      ['2023-12-31 23:00:00.0000000 -08:00'], // 07:00 UTC
    ];
    const asc = sortPermutation(rows, rows.length, { col: 0, dir: 'asc' }, 'date');
    expect([...asc]).toEqual([2, 0, 3, 1, 4]);
  });

  it('sorts numerics with NULLs first ascending and last descending, stable', () => {
    const rows: CellValue[][] = [[3], [null], [1], [2], [null], [1]];
    const asc = sortPermutation(rows, rows.length, { col: 0, dir: 'asc' }, 'number');
    expect(apply(rows, asc)).toEqual([null, null, 1, 1, 2, 3]);
    expect([...asc].slice(0, 2)).toEqual([1, 4]);
    const desc = sortPermutation(rows, rows.length, { col: 0, dir: 'desc' }, 'number');
    expect(apply(rows, desc)).toEqual([3, 2, 1, 1, null, null]);
    expect([...desc].slice(2, 4)).toEqual([2, 5]);
  });

  it('preserves 100 ns ticks and stable ties across leap days, century boundaries and offsets', () => {
    const order = sortBothDirections(
      [
        '9999-12-31 23:59:59.9999999 +00:00',
        '2000-03-01 13:59:59.1 +14:00',
        '0001-01-01 00:00:00 +00:00',
        '2000-02-29 09:59:59.1000000 -14:00',
        '2000-02-29 23:59:59.0999999 +00:00',
        '1900-03-01 00:00:00 +00:00',
        '1900-02-28 23:00:00 -01:00',
        '9999-12-31 23:59:59.9999998 +00:00',
        null,
      ],
      'date',
    );
    expect([...order.asc]).toEqual([8, 2, 5, 6, 4, 1, 3, 7, 0]);
    expect([...order.desc]).toEqual([0, 7, 1, 3, 4, 5, 6, 2, 8]);
  });

  it('keeps all 38 decimal places and compares signed groups on either side of zero', () => {
    const tiny = `0.${'0'.repeat(37)}1`;
    const values = [tiny, `-${tiny}`, null, `0.${'9'.repeat(38)}`, `-0.${'0'.repeat(38)}`, `0.${'0'.repeat(38)}`];
    const order = sortBothDirections(values, 'number');
    expect([...order.asc]).toEqual([2, 1, 4, 5, 0, 3]);
    expect([...order.desc]).toEqual([3, 0, 4, 5, 1, 2]);
    const large = ['9'.repeat(38), '1' + '0'.repeat(37), '9'.repeat(37), '9'.repeat(37) + '8'];
    expect([...sortBothDirections(large, 'number').asc]).toEqual([2, 1, 3, 0]);
  });

  it('compares decimal strings exactly, and numeric-looking text columns numerically', () => {
    const rows: CellValue[][] = [['10.5'], ['9.25'], ['-1'], ['12345678901234567890.2'], ['12345678901234567890.1']];
    expect(apply(rows, sortPermutation(rows, rows.length, { col: 0, dir: 'asc' }, 'number'))).toEqual([
      '-1',
      '9.25',
      '10.5',
      '12345678901234567890.1',
      '12345678901234567890.2',
    ]);
    expect(apply(rows, sortPermutation(rows, rows.length, { col: 0, dir: 'asc' }, 'text'))[1]).toBe('9.25');
  });

  it('keeps exact negative ties stable and orders different magnitudes across zero', () => {
    const rows = [
      ['-9007199254740992.01'],
      ['0.00'],
      ['-9007199254740992.02'],
      ['-9007199254740992.01'],
      ['-1.00'],
      ['10.00'],
      ['2.00'],
    ];
    expect([...sortPermutation(rows, rows.length, { col: 0, dir: 'asc' }, 'number')]).toEqual([2, 0, 3, 4, 1, 6, 5]);
    expect([...sortPermutation(rows, rows.length, { col: 0, dir: 'desc' }, 'number')]).toEqual([5, 6, 1, 4, 0, 3, 2]);
    const mixed = [['-.5'], ['-0.50'], ['0.00'], ['+0'], ['-0']];
    expect([...sortPermutation(mixed, mixed.length, { col: 0, dir: 'asc' }, 'text')]).toEqual([0, 1, 2, 3, 4]);
  });

  it('sorts text case-insensitively and only the first `count` rows', () => {
    const rows: CellValue[][] = [['b'], ['A'], ['a'], ['C'], ['0']];
    const perm = sortPermutation(rows, 4, { col: 0, dir: 'asc' }, 'text');
    expect(perm.length).toBe(4);
    expect(apply(rows, perm)).toEqual(['A', 'a', 'b', 'C']);
  });

  it('cycles header sort asc → desc → none', () => {
    expect(nextSort(null, 2)).toEqual({ col: 2, dir: 'asc' });
    expect(nextSort({ col: 2, dir: 'asc' }, 2)).toEqual({ col: 2, dir: 'desc' });
    expect(nextSort({ col: 2, dir: 'desc' }, 2)).toBeNull();
    expect(nextSort({ col: 1, dir: 'desc' }, 2)).toEqual({ col: 2, dir: 'asc' });
  });

  it('reverses value groups without reversing ties in the background sort', () => {
    const text = sortBothDirections(['a', null, 'B', 'A', null, 'b'], 'text');
    expect([...text.asc]).toEqual([1, 4, 0, 3, 2, 5]);
    expect([...text.desc]).toEqual([2, 5, 0, 3, 1, 4]);
    const numbers = sortBothDirections(['9007199254740992.02', '9007199254740992.01', '9007199254740992.02'], 'number');
    expect([...numbers.asc]).toEqual([1, 0, 2]);
    expect([...numbers.desc]).toEqual([0, 2, 1]);
  });
});

describe('selection model', () => {
  const size = { rows: 100, cols: 5 };

  it('extends a rectangular range from the anchor', () => {
    const sel = extendSelection(selectCell({ row: 5, col: 3 }), { row: 2, col: 1 });
    expect(sel.ranges).toEqual([{ top: 2, bottom: 5, left: 1, right: 3 }]);
    expect(sel.anchor).toEqual({ row: 5, col: 3 });
    expect(selectionShape(sel)).toEqual({ rows: [2, 3, 4, 5], cols: [1, 2, 3] });
  });

  it('moves the active cell, extends with shift, clamps at edges and pages', () => {
    let sel = moveSelection(null, 'down', size);
    expect(sel?.anchor).toEqual({ row: 0, col: 0 });
    sel = moveSelection(sel, 'left', size);
    expect(sel?.anchor).toEqual({ row: 0, col: 0 });
    sel = moveSelection(sel, 'right', size, { extend: true });
    sel = moveSelection(sel, 'down', size, { extend: true });
    expect(sel?.ranges).toEqual([{ top: 0, bottom: 1, left: 0, right: 1 }]);
    sel = moveSelection(sel, 'pageDown', size, { page: 30 });
    expect(sel?.anchor).toEqual({ row: 30, col: 0 });
    expect(moveSelection(sel, 'last', size)?.anchor).toEqual({ row: 99, col: 4 });
    expect(moveSelection(sel, 'rowEnd', size)?.anchor).toEqual({ row: 30, col: 4 });
    expect(moveSelection(sel, 'top', size)?.anchor).toEqual({ row: 0, col: 0 });
  });

  it('selects rows (shift extends, cmd adds) and columns', () => {
    let sel = selectRows(null, 4, size);
    sel = selectRows(sel, 6, size, { extend: true });
    expect(sel.ranges).toEqual([{ top: 4, bottom: 6, left: 0, right: 4 }]);
    sel = selectRows(sel, 10, size, { additive: true });
    expect(selectionShape(sel).rows).toEqual([4, 5, 6, 10]);
    expect(selectedCellCount(sel)).toBe(20);
    expect(rowSelectionKey(sel, 5)).toBe('0-4');
    expect(rowSelectionKey(sel, 7)).toBe('');
    const cols = selectColumns(null, 2, size);
    expect(cols.ranges).toEqual([{ top: 0, bottom: 99, left: 2, right: 2 }]);
  });

  it('merges overlapping spans per row and detects non-rectangular selections', () => {
    let sel = addCell(selectCell({ row: 1, col: 0 }), { row: 1, col: 1 });
    sel = addCell(sel, { row: 2, col: 3 });
    expect(rowSelectionKey(sel, 1)).toBe('0-1');
    expect(selectedCellCount(sel)).toBe(3);
  });

  it('copies disjoint columns in display order without duplicating overlaps', () => {
    let sel = selectColumns(null, 4, { rows: 3, cols: 5 });
    sel = selectColumns(sel, 1, { rows: 3, cols: 5 }, { additive: true });
    sel = selectColumns(sel, 2, { rows: 3, cols: 5 }, { extend: true });
    sel = selectColumns(sel, 2, { rows: 3, cols: 5 }, { additive: true });
    expect(selectionShape(sel)).toEqual({ rows: [0, 1, 2], cols: [1, 2, 4] });
    expect(selectedCellCount(sel)).toBe(9);
  });

  it('select all and clamping after the grid shrinks', () => {
    expect(selectAll({ rows: 0, cols: 3 })).toBeNull();
    const all = selectAll(size)!;
    expect(all.ranges).toEqual([{ top: 0, left: 0, bottom: 99, right: 4 }]);
    const clamped = clampSelection(all, { rows: 10, cols: 2 });
    expect(clamped?.ranges).toEqual([{ top: 0, left: 0, bottom: 9, right: 1 }]);
    expect(clamped?.focus).toEqual({ row: 9, col: 1 });
    expect(clampSelection(selectCell({ row: 50, col: 0 }), { rows: 10, cols: 2 })).toBeNull();
  });
});

describe('columns and cells', () => {
  it('names empty headers like SSMS and keeps duplicates', () => {
    expect(headerLabel({ name: '' })).toEqual({ text: '(No column name)', unnamed: true });
    expect(headerLabel({ name: 'id' })).toEqual({ text: 'id', unnamed: false });
  });

  it('normalises SQL Server and tedious type names', () => {
    expect(baseSqlType('IntN')).toBe('int');
    expect(baseSqlType('DateTime2N')).toBe('datetime2');
    expect(baseSqlType('decimal(38,10)')).toBe('decimal');
    expect(columnKind({ sqlType: 'BitN' })).toBe('bit');
    expect(columnKind({ sqlType: 'VarBinary' })).toBe('binary');
    expect(columnKind({ sqlType: 'sql_variant' })).toBe('other');
  });

  it('renders line breaks and tabs as glyphs and caps long values', () => {
    expect(displaySegments('plain').segments).toBeNull();
    expect(displaySegments('a\r\nb\tc').segments).toEqual([
      { text: 'a' },
      { text: '↵', glyph: true },
      { text: 'b' },
      { text: '⇥', glyph: true },
      { text: 'c' },
    ]);
    expect(displaySegments('x'.repeat(1000)).text).toHaveLength(401);
  });
});

describe('width estimation', () => {
  const measure = { mono: (n: number) => n * 7, header: (t: string) => t.length * 6 };

  it('fits the longest sampled value or the header, within bounds', () => {
    expect(estimateColumnWidth(col(0, 'x', 'int'), [1, 22, 333], measure)).toBe(6 + 22 + 22);
    expect(estimateColumnWidth(col(0, 'x', 'bit'), [true], { ...measure, header: () => 0 })).toBe(MIN_COLUMN_WIDTH);
    expect(estimateColumnWidth(col(0, 'name'), ['a'.repeat(20)], measure)).toBe(21 * 7 + 22);
    expect(estimateColumnWidth(col(0, 'a_very_long_column_header_name'), ['x'], measure)).toBe(30 * 6 + 22 + 22);
    expect(estimateColumnWidth(col(0, 'notes'), ['x'.repeat(5000)], measure)).toBe(MAX_INITIAL_COLUMN_WIDTH);
  });

  it('falls back to the type when nothing non-NULL was sampled', () => {
    expect(estimateColumnWidth(col(0, 'g', 'uniqueidentifier'), [], measure)).toBe(36 * 7 + 22);
    expect(estimateColumnWidth(col(0, 'd', 'datetime2'), [null, null], measure)).toBe(27 * 7 + 22);
  });
});

describe('find in results', () => {
  const rows: CellValue[][] = [
    ['Alpha', null, 'x'],
    ['beta', 'ALPHABET', 'NULL'],
    ['gamma', 'delta', 'alp'],
  ];
  const req = { rowAt: (r: number) => rows[r]!, rowCount: 3, colCount: 3 };

  it('matches case-insensitively in display order and never matches NULL cells', async () => {
    const m = await findMatches({ ...req, query: 'alp' });
    expect(m.count).toBe(3);
    expect([...m.rows.slice(0, 3)]).toEqual([0, 1, 2]);
    expect([...m.cols.slice(0, 3)]).toEqual([0, 1, 2]);
    expect((await findMatches({ ...req, query: 'null' })).count).toBe(1);
  });

  it('finds the next match from a cell, wrapping', async () => {
    const m = await findMatches({ ...req, query: 'alp' });
    expect(matchIndexFrom(m, 1, 0)).toBe(1);
    expect(matchIndexFrom(m, 2, 3)).toBe(0);
  });

  it('extends a streaming search without revisiting earlier rows, even after cancellation', async () => {
    const matches = await findMatches({ ...req, rowCount: 1, query: 'alp' });
    const previous = { matches, rows: 1 };
    const visited: number[] = [];
    const request = {
      ...req,
      query: 'alp',
      rowAt: (r: number) => {
        visited.push(r);
        return rows[r]!;
      },
    };
    const controller = new AbortController();
    await expect(
      findMatches(request, {
        previous,
        chunkCells: 3,
        signal: controller.signal,
        yieldFn: async () => controller.abort(),
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(matches.count).toBe(1);
    const result = await findMatches(request, { previous });
    expect(visited).toEqual([1, 1, 2]);
    expect([...result.rows.slice(0, result.count)]).toEqual([0, 1, 2]);
    expect([...result.cols.slice(0, result.count)]).toEqual([0, 1, 2]);
  });
});

describe('value formatting', () => {
  it('re-indents JSON without changing literals', () => {
    expect(formatJson('{"a":12345678901234567890.1234567890,"b":[1, "x, y"],"c":{}}')).toBe(
      '{\n  "a": 12345678901234567890.1234567890,\n  "b": [\n    1,\n    "x, y"\n  ],\n  "c": {}\n}',
    );
    expect(formatJson('{"a": "q\\"{"}')).toBe('{\n  "a": "q\\"{"\n}');
    expect(formatJson('{oops')).toBeNull();
    expect(detectFormat('[1,2]')).toBe('json');
    expect(detectFormat('plain')).toBe('text');
  });

  it('re-indents XML fragments, keeping simple elements on one line', () => {
    expect(formatXml('<a><b>1</b><c x="2"/></a>')).toBe('<a>\n  <b>1</b>\n  <c x="2"/>\n</a>');
    expect(formatXml('<r>1</r><r>2</r>')).toBe('<r>1</r>\n<r>2</r>');
    expect(detectFormat('<a><b>1</b></a>')).toBe('xml');
  });

  it('keeps a ">" inside an XML attribute value within its tag', () => {
    // Valid XML in a text column (the xml type escapes it as &gt;); the tag must not be split at it.
    expect(formatXml('<a t="x>y"><b u=\'1>0\'/></a>')).toBe('<a t="x>y">\n  <b u=\'1>0\'/>\n</a>');
  });
});
