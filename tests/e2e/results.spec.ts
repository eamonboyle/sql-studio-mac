/**
 * M5 results grid + Messages through the real built app and the real test SQL Server
 * (sqlstudio_test, read-only queries). Also measures grid scrolling frame times and memory
 * (printed and written to artifacts/verification/results-perf.json).
 */
import { expect, test, type Page } from '@playwright/test';
import { config } from 'dotenv';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, ROOT, setTheme, type LaunchedApp } from './helpers/app';

config({ path: join(ROOT, '.env.test.local'), quiet: true });
const env = {
  server: process.env.SQLSTUDIO_TEST_SERVER ?? 'localhost',
  port: process.env.SQLSTUDIO_TEST_PORT ?? '1433',
  user: process.env.SQLSTUDIO_TEST_USER ?? '',
  password: process.env.SQLSTUDIO_TEST_PASSWORD ?? '',
  database: process.env.SQLSTUDIO_TEST_DATABASE ?? 'sqlstudio_test',
  trustCert: process.env.SQLSTUDIO_TEST_TRUST_CERT === '1',
};
const configured = Boolean(process.env.SQLSTUDIO_TEST_DATABASE && env.user && env.password);
test.skip(!configured, 'No test SQL Server configured (.env.test.local missing or incomplete)');
test.setTimeout(180_000);

const TMP_ROOT = join(ROOT, 'artifacts/verification/tmp');
const SIZES = [
  [1280, 800],
  [1440, 900],
  [1920, 1080],
] as const;
let app: LaunchedApp | undefined;
let userDataDir: string;

test.beforeEach(async () => {
  await mkdir(TMP_ROOT, { recursive: true });
  userDataDir = await mkdtemp(join(TMP_ROOT, 'e2e-results-'));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(userDataDir, { recursive: true, force: true });
});

async function invoke<T>(page: Page, channel: string, input?: unknown): Promise<T> {
  const res = await page.evaluate(([c, i]) => window.sqlStudio.invoke(c as never, i), [channel, input] as const);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value as T;
}

const node = (page: Page, label: string) => page.locator(`[data-testid="explorer-node"][aria-label="${label}"]`);

/** Connects a development profile and opens a query tab on the test database. */
async function queryTab(): Promise<{ app: LaunchedApp; page: Page }> {
  app = await launchApp({ userDataDir });
  await app.setViewport(1280, 800);
  await setTheme(app.page, 'dark');
  const { page } = app;
  await invoke(page, 'connections:save', {
    profile: {
      name: 'Local SQL Server',
      server: env.server,
      port: Number(env.port),
      authType: 'sql',
      username: env.user,
      environment: 'development',
      trustServerCertificate: env.trustCert,
      rememberPassword: true,
    },
    password: env.password,
  });
  await page.reload();
  await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]');
  const connection = page
    .getByTestId('connection-row')
    .filter({ has: page.getByText('Local SQL Server', { exact: true }) });
  await connection.dblclick();
  await expect(connection).toHaveAttribute('data-connection-state', 'connected');
  if ((await connection.getAttribute('aria-expanded')) !== 'true') await connection.dblclick();
  await node(page, env.database).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New query' }).click();
  await expect(page.getByTestId('sql-editor')).toBeVisible();
  return { app, page };
}

/** Replaces the editor text, runs it (Cmd+Enter) and waits for the execution to finish. */
async function runSql(page: Page, sql: string): Promise<void> {
  const panel = page.getByTestId('results-panel');
  const before = await panel.getAttribute('data-execution-id');
  await page.getByTestId('sql-editor').locator('.view-lines').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.insertText(sql);
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(panel).not.toHaveAttribute('data-execution-id', before ?? '');
  await expect(panel).toHaveAttribute('data-status', /^(completed|failed|cancelled)$/, { timeout: 60_000 });
}

/** Captures `name` in dark + light at 1280×800, 1440×900 and 1920×1080. */
async function shots(page: Page, name: string, prepare?: () => Promise<void>): Promise<void> {
  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    for (const [w, h] of SIZES) {
      await app!.setViewport(w, h);
      await prepare?.();
      await page.waitForTimeout(200);
      await app!.screenshot(`${name}-${theme}-${w}x${h}`);
    }
  }
  await setTheme(page, 'dark');
  await app!.setViewport(1280, 800);
  await page.waitForTimeout(150);
}

const grid = (page: Page) => page.getByTestId('results-grid');
const cell = (page: Page, r: number, c: number) => grid(page).locator(`[data-cell][data-r="${r}"][data-c="${c}"]`);
const headers = (page: Page) => grid(page).getByRole('columnheader');
const clipboardText = (a: LaunchedApp) => a.electronApp.evaluate(({ clipboard }) => clipboard.readText());

/** Scrolls the grid until column `col` is rendered (columns are virtualised). */
async function revealColumn(page: Page, col: number): Promise<void> {
  await page.evaluate(async (c) => {
    const el = document.querySelector<HTMLElement>('[data-testid="results-grid"]')!;
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const header = () => el.querySelector<HTMLElement>(`[data-header][data-c="${c}"]`);
    el.scrollLeft = 0;
    await frame();
    while (!header() && el.scrollLeft + el.clientWidth < el.scrollWidth) {
      el.scrollLeft += 300;
      await frame();
    }
    const h = header();
    if (h) el.scrollLeft = Math.max(0, h.offsetLeft - 80);
    await frame();
  }, col);
  await expect(grid(page).locator(`[data-header][data-c="${col}"]`)).toBeAttached();
}

// TypeSamples column indexes.
const COL = { label: 1, nvarchar: 3, decimal: 13, json: 30 } as const;

test('type samples: NULL and Unicode, selection, TSV copy, local sort, find and value inspector', async () => {
  const { page } = await queryTab();
  await runSql(page, 'SELECT TOP (200) * FROM dbo.BigTable ORDER BY Id;');
  await expect(page.getByTestId('result-tab')).toHaveText(['Results (200 rows)']);
  await expect(page.getByTestId('execution-state')).toHaveText(/^200 rows in /);
  await shots(page, 'm5-results-success');

  await runSql(page, 'SELECT * FROM dbo.TypeSamples ORDER BY Id;');
  await expect(page.getByTestId('result-tab')).toHaveText(['Results (7 rows)']);
  await expect(headers(page).first()).toHaveText('Id');

  // NULL is distinct from text; numbers are right-aligned; Unicode intact; line breaks as glyphs.
  const nv = COL.nvarchar;
  await expect(cell(page, 0, nv)).toHaveText('Unicode: 😀 🎉 漢字 日本語 한국어 مرحبا بالعالم Ünïcødé ñ é ß');
  await expect(cell(page, 2, nv).locator('.italic')).toHaveText('NULL');
  await expect(cell(page, 3, nv)).toHaveText('line1↵line2↵line3');
  await expect(cell(page, 0, 0)).toHaveClass(/text-right/);

  // Decimal(38,10) arrives exact from the patched driver (ADR 0009): full digits, no precision warning.
  await revealColumn(page, COL.decimal);
  await expect(grid(page).locator(`[data-header][data-c="${COL.decimal}"]`)).toContainText('c_decimal');
  await expect(cell(page, 0, COL.decimal)).toHaveText('12345678901234567890.1234567890');
  await expect(cell(page, 1, COL.decimal)).toHaveText('-9999999999999999999999999999.9999999999');
  await expect(grid(page).locator('[data-testid="precision-warning"]')).toHaveCount(0);
  await shots(page, 'm5-results-null-unicode', async () => {
    await grid(page).evaluate((el) => (el.scrollLeft = 0));
  });

  // Rectangular selection + Cmd+C → Excel-compatible TSV (quotes around tab/newline values).
  await grid(page).evaluate((el) => (el.scrollLeft = 0));
  await cell(page, 2, 1).click();
  await cell(page, 3, 3).click({ modifiers: ['Shift'] });
  await expect(grid(page).locator('[aria-selected="true"]')).toHaveCount(6);
  await page.keyboard.press('ControlOrMeta+C');
  await expect
    .poll(() => clipboardText(app!))
    .toBe('all nulls\tNULL\tNULL\nnasty strings\t"tab\ttab"\t"line1\r\nline2\nline3"');
  await expect(page.getByTestId('results-notice')).toHaveText('Copied 6 cells');
  await page.keyboard.press('ControlOrMeta+Shift+C');
  await expect.poll(() => clipboardText(app!)).toMatch(/^Label\tc_varchar\tc_nvarchar\n/);
  await shots(page, 'm5-results-selection');

  // Column resize: drag the header edge, double-click it to autosize.
  const label = headers(page).nth(COL.label);
  const widthOf = async () => Math.round((await label.boundingBox())!.width);
  const initial = await widthOf();
  const handle = label.locator('[data-resizer]');
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 80, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(widthOf).toBeGreaterThan(initial + 60);
  await handle.dblclick();
  await expect.poll(widthOf).toBeLessThan(initial + 10);

  // Keyboard: Down extends nothing, moves the active cell; Cmd+A selects all.
  await page.keyboard.press('ArrowDown');
  await expect(grid(page).locator('[aria-selected="true"]')).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+A');
  await expect(cell(page, 0, 0)).toHaveAttribute('aria-selected', 'true');

  // Local sort by Label (descending) keeps original row numbers; clearing restores order.
  await headers(page).nth(1).hover();
  await headers(page).nth(1).locator('[data-sort]').click();
  await headers(page).nth(1).locator('[data-sort]').click();
  await expect(page.getByTestId('sorted-locally')).toContainText('Sorted locally by Label');
  await expect(cell(page, 0, 1)).toHaveText('typical');
  await expect(grid(page).locator('[data-gutter="0"]')).toHaveText('1');
  await expect(grid(page).locator('[data-gutter="1"]')).toHaveText('4');
  await page.getByRole('button', { name: 'Clear local sort' }).click();
  await expect(cell(page, 0, 1)).toHaveText('typical');
  await expect(grid(page).locator('[data-gutter="1"]')).toHaveText('2');

  // Find (Cmd+F scoped to the grid).
  await cell(page, 0, 0).click();
  await page.keyboard.press('ControlOrMeta+F');
  await page.getByRole('textbox', { name: 'Find in loaded rows' }).fill('formula');
  await expect(page.getByTestId('results-find-count')).toHaveText('1 of 2');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('results-find-count')).toHaveText('2 of 2');
  await app!.screenshot('m5-results-find-dark-1280x800');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('results-find')).toBeHidden();

  // Full-value inspection: JSON pretty-printed in read-only Monaco.
  const jsonCol = COL.json;
  await revealColumn(page, jsonCol);
  await cell(page, 0, jsonCol).dblclick();
  const inspector = page.getByTestId('value-inspector');
  await expect(inspector).toBeVisible();
  await expect(inspector).toContainText('nvarchar(max)');
  await expect(inspector.getByTestId('value-inspector-editor').locator('.view-lines')).toContainText('"b": [');
  await shots(page, 'm5-value-inspector');
  await inspector.getByRole('button', { name: 'Copy value' }).click();
  await expect.poll(() => clipboardText(app!)).toBe('{"a":1,"b":[1,2,3],"c":{"d":"e"},"s":"😀"}');
  await page.keyboard.press('Escape');
  await expect(inspector).toBeHidden();
  expect(app!.consoleErrors).toEqual([]);
});

test('multiple result sets, zero-row sets, duplicate names, and SQL error messages', async () => {
  const { page } = await queryTab();
  await runSql(page, 'EXEC dbo.usp_MultiResult;');
  await expect(page.getByTestId('result-tab')).toHaveText([
    /^Results 1 \(\d+ rows\)$/,
    'Results 2 (0 rows)',
    'Results 3 (1 row)',
  ]);
  await page.getByTestId('result-tab').nth(1).click();
  await expect(headers(page)).toHaveText(['OrderId', 'OrderDate', 'Status', 'ShippedAt']);
  await expect(grid(page)).toContainText('No rows');
  await page.getByTestId('result-tab').nth(2).click();
  await expect(cell(page, 0, 2)).toHaveText('3.50');
  await page.getByTestId('result-tab').nth(0).click();
  await shots(page, 'm5-results-multiple-sets');

  await runSql(page, 'EXEC dbo.usp_DuplicateColumns;\nSELECT 1, 2 AS [two], 3;');
  await expect(page.getByTestId('result-tab')).toHaveCount(2);
  await expect(headers(page)).toHaveText(['id', 'id', 'name', 'name']);
  await page.getByTestId('result-tab').nth(1).click();
  await expect(headers(page)).toHaveText(['(No column name)', 'two', '(No column name)']);

  // Running state: spinner, batch/receive text and a ticking elapsed time.
  await page.getByTestId('sql-editor').locator('.view-lines').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.insertText('EXEC dbo.usp_Slow @seconds = 2;');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByTestId('execution-state')).toContainText('Executing…');
  await expect(page.getByTestId('results-panel')).toContainText('Waiting for results');
  await page.waitForTimeout(700);
  await expect(page.getByTestId('execution-state')).toContainText(/\d\.\d+ s/);
  await app!.screenshot('m5-results-running-dark-1280x800');
  await expect(page.getByTestId('results-panel')).toHaveAttribute('data-status', 'completed', { timeout: 15_000 });
  await expect(page.getByTestId('result-tab')).toHaveText(['Results (1 row)']);

  // Error before any result set → Messages selected automatically, error badge, click → editor line.
  await runSql(page, "PRINT 'starting';\nSELECT 1 AS ok\nFROM dbo.DoesNotExist;");
  await expect(page.getByTestId('messages-tab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('messages-tab')).toContainText('1');
  const error = page.locator('[data-testid="message-line"][data-kind="error"]');
  await expect(error).toContainText("Msg 208, Level 16, State 1, Line 2\nInvalid object name 'dbo.DoesNotExist'.");
  await expect(page.locator('[data-testid="message-line"][data-kind="print"]')).toHaveText('starting');
  await expect(page.getByTestId('messages-panel')).toContainText('Completion time:');
  await shots(page, 'm5-results-error-messages');
  await error.click();
  await expect(page.getByTestId('sql-editor').locator('.line-numbers.active-line-number')).toHaveText('2');
  expect(app!.consoleErrors).toEqual([]);
});

interface FrameStats {
  frames: number;
  meanMs: number;
  p95Ms: number;
  maxMs: number;
  over33ms: number;
}

/** Programmatic scroll; samples requestAnimationFrame deltas. */
async function measureScroll(page: Page, opts: { dx: number; dy: number; frames: number }): Promise<FrameStats> {
  return page.evaluate(async ({ dx, dy, frames }) => {
    const el = document.querySelector<HTMLElement>('[data-testid="results-grid"]')!;
    el.scrollTop = 0;
    el.scrollLeft = 0;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const deltas: number[] = [];
    let last = performance.now();
    await new Promise<void>((resolve) => {
      const step = () => {
        const now = performance.now();
        deltas.push(now - last);
        last = now;
        if (dy) el.scrollTop = el.scrollTop + dy >= el.scrollHeight - el.clientHeight ? 0 : el.scrollTop + dy;
        if (dx) el.scrollLeft = el.scrollLeft + dx >= el.scrollWidth - el.clientWidth ? 0 : el.scrollLeft + dx;
        if (deltas.length < frames) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
    const d = deltas.slice(2).sort((a, b) => a - b);
    const mean = d.reduce((s, x) => s + x, 0) / d.length;
    return {
      frames: d.length,
      meanMs: Math.round(mean * 10) / 10,
      p95Ms: Math.round(d[Math.floor(d.length * 0.95)]! * 10) / 10,
      maxMs: Math.round(d[d.length - 1]! * 10) / 10,
      over33ms: d.filter((x) => x > 33.4).length,
    };
  }, opts);
}

async function rendererMemoryMb(a: LaunchedApp): Promise<{ heapUsedMb: number; rendererWorkingSetMb: number }> {
  const heap = await a.page.evaluate(() => {
    const m = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    return m ? m.usedJSHeapSize : 0;
  });
  const workingSet = await a.electronApp.evaluate(({ app: electron }) =>
    electron
      .getAppMetrics()
      .filter((m) => m.type === 'Tab')
      .reduce((s, m) => s + m.memory.workingSetSize, 0),
  );
  return { heapUsedMb: Math.round(heap / 1048576), rendererWorkingSetMb: Math.round(workingSet / 1024) };
}

test('large results: visible preview limit, 100k-row scrolling, wide table, big copy (perf)', async () => {
  const { page } = await queryTab();
  await runSql(page, 'SELECT * FROM dbo.BigTable ORDER BY Id;');
  await expect(page.getByTestId('result-tab')).toHaveText([/Results \(10,000 rows\)/]);
  await expect(page.getByTestId('truncation-banner')).toHaveText(
    /Showing the first 10,000 of 100,000 rows received\. Raise the preview limit in Settings to load more\./,
  );
  await shots(page, 'm5-results-large', async () => {
    await grid(page).evaluate((el) => (el.scrollTop = 4000 * 22));
  });

  // Raise the preview limit and load all 100k rows.
  await invoke(page, 'settings:update', { previewRowLimit: 100_000 });
  // Sample frames while 100k rows stream in (rows are appended in place; only new rows render).
  const streaming = page.evaluate(async () => {
    const panel = document.querySelector<HTMLElement>('[data-testid="results-panel"]')!;
    const before = panel.dataset.executionId;
    const deltas: number[] = [];
    let last = performance.now();
    let startedAt = 0;
    await new Promise<void>((resolve) => {
      const tick = () => {
        const now = performance.now();
        const fresh = panel.dataset.executionId !== before;
        if (fresh && !startedAt) startedAt = now;
        if (startedAt) deltas.push(now - last);
        last = now;
        if (fresh && /^(completed|failed|cancelled)$/.test(panel.dataset.status ?? '')) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const sorted = deltas.slice(1).sort((a, b) => a - b);
    return {
      wallMs: Math.round(performance.now() - startedAt),
      frames: sorted.length,
      p95Ms: Math.round((sorted[Math.floor(sorted.length * 0.95)] ?? 0) * 10) / 10,
      maxMs: Math.round((sorted[sorted.length - 1] ?? 0) * 10) / 10,
    };
  });
  await runSql(page, 'SELECT * FROM dbo.BigTable ORDER BY Id;');
  const streamFrames = await streaming;
  const loadMs = streamFrames.wallMs;
  await expect(page.getByTestId('result-tab')).toHaveText(['Results (100,000 rows)']);
  await expect(page.getByTestId('truncation-banner')).toBeHidden();
  const memory100k = await rendererMemoryMb(app!);
  const scroll100k = await measureScroll(page, { dx: 0, dy: 22 * 12, frames: 300 });
  const scroll100kJump = await measureScroll(page, { dx: 0, dy: 22 * 2000, frames: 120 });
  const domRows = await grid(page).locator('[role="row"]').count();
  expect(domRows).toBeLessThan(120);

  // Copying all 100k rows must not freeze the UI: frames keep flowing while it builds.
  await grid(page).click();
  const copyStats = await page.evaluate(async () => {
    const deltas: number[] = [];
    let last = performance.now();
    let running = true;
    const tick = () => {
      const now = performance.now();
      deltas.push(now - last);
      last = now;
      if (running) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const started = performance.now();
    document
      .querySelector('[data-testid="results-grid"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true }));
    await new Promise((r) => setTimeout(r, 50));
    document
      .querySelector('[data-testid="results-grid"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true }));
    await new Promise<void>((resolve) => {
      const check = () =>
        document.querySelector('[data-testid="results-notice"]')?.textContent?.startsWith('Copied')
          ? resolve()
          : setTimeout(check, 20);
      check();
    });
    running = false;
    return { copyMs: Math.round(performance.now() - started), maxFrameMs: Math.round(Math.max(...deltas)) };
  });
  const copied = await clipboardText(app!);
  expect(copied.split('\n')).toHaveLength(100_000);

  // Change direction before the first large sort finishes, then clear it.
  await grid(page).evaluate((el) => {
    el.scrollTop = 0;
    const button = el.querySelector<HTMLButtonElement>('[data-header][data-c="0"] [data-sort]')!;
    button.click();
  });
  await headers(page).first().locator('[data-sort]').click();
  await expect(cell(page, 0, 0)).toHaveText('100000');
  await page.getByRole('button', { name: 'Clear local sort' }).click();
  await expect(cell(page, 0, 0)).toHaveText('1');

  // 1000 rows × 61 columns: horizontal and vertical virtualisation.
  await runSql(page, 'SELECT TOP 1000 * FROM dbo.WideTable ORDER BY RowId;');
  await expect(page.getByTestId('result-tab')).toHaveText(['Results (1,000 rows)']);
  const domCells = await grid(page).locator('[data-cell]').count();
  const scrollWideX = await measureScroll(page, { dx: 40, dy: 0, frames: 240 });
  const scrollWideXY = await measureScroll(page, { dx: 25, dy: 22 * 3, frames: 240 });
  const memoryWide = await rendererMemoryMb(app!);

  const report = {
    environment: {
      platform: `${process.platform} ${process.arch}`,
      electron: await app!.electronApp.evaluate(() => process.versions.electron),
      hiddenWindow: (process.env.SQLSTUDIO_E2E_SHOW ?? '0') !== '1',
      viewport: '1280x800',
      density: 'compact (22px rows)',
    },
    bigTable100k: {
      loadMs,
      streamFrames,
      memory: memory100k,
      scrollSteady: scroll100k,
      scrollJumps: scroll100kJump,
      domRows,
    },
    copy100kRows: { ...copyStats, chars: copied.length },
    wideTable1000x61: { domCells, scrollHorizontal: scrollWideX, scrollDiagonal: scrollWideXY, memory: memoryWide },
  };
  console.log(JSON.stringify(report, null, 2));
  await writeFile(join(ROOT, 'artifacts/verification/results-perf.json'), JSON.stringify(report, null, 2));
  expect(domCells).toBeLessThan(1500);
  expect(scroll100k.p95Ms).toBeLessThan(50);
  expect(app!.consoleErrors).toEqual([]);
});
