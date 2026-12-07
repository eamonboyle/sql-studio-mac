/**
 * M2 connections through the real built app and the real test SQL Server: dialog → test →
 * save with remember password → connect → relaunch, plus prompts, context menu actions and the
 * production indicator. Uses real safeStorage (mock keychain in e2e mode).
 */
import { expect, test, type Page } from '@playwright/test';
import { config } from 'dotenv';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { connect as tcpConnect, createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { launchApp, ROOT, setTheme, type LaunchedApp } from './helpers/app';

config({ path: join(ROOT, '.env.test.local'), quiet: true });
const env = {
  server: process.env.SQLSTUDIO_TEST_SERVER ?? 'localhost',
  port: process.env.SQLSTUDIO_TEST_PORT ?? '1433',
  user: process.env.SQLSTUDIO_TEST_USER ?? '',
  password: process.env.SQLSTUDIO_TEST_PASSWORD ?? '',
  trustCert: process.env.SQLSTUDIO_TEST_TRUST_CERT === '1',
};
const configured = Boolean(process.env.SQLSTUDIO_TEST_DATABASE && env.user && env.password);
test.skip(!configured, 'No test SQL Server configured (.env.test.local missing or incomplete)');

const TMP_ROOT = join(ROOT, 'artifacts/verification/tmp');
let app: LaunchedApp | undefined;
let userDataDir: string;

test.beforeEach(async () => {
  await mkdir(TMP_ROOT, { recursive: true });
  userDataDir = await mkdtemp(join(TMP_ROOT, 'e2e-connections-'));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(userDataDir, { recursive: true, force: true });
});

async function start(): Promise<LaunchedApp> {
  app = await launchApp({ userDataDir });
  await app.setViewport(1280, 800);
  await setTheme(app.page, 'dark');
  return app;
}

function row(page: Page, name: string) {
  return page.getByTestId('connection-row').filter({ has: page.getByText(name, { exact: true }) });
}

async function invoke<T>(page: Page, channel: string, input?: unknown): Promise<T> {
  const res = await page.evaluate(([c, i]) => window.sqlStudio.invoke(c as never, i), [channel, input] as const);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value as T;
}

async function saveProfile(page: Page, profile: Record<string, unknown>, password?: string): Promise<{ id: string }> {
  const draft = {
    server: env.server,
    port: Number(env.port),
    authType: 'sql',
    username: env.user,
    trustServerCertificate: env.trustCert,
    ...profile,
  };
  return invoke(page, 'connections:save', { profile: draft, password });
}

test('creates, tests and connects a profile; the saved password survives a relaunch encrypted', async () => {
  const { page } = await start();
  await page.getByTestId('explorer').getByRole('button', { name: 'New connection' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New connection' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Name', { exact: true })).toBeFocused();

  // Inline validation before anything is sent.
  await dialog.getByRole('button', { name: 'Test connection' }).click();
  await expect(dialog.getByText('Enter a name.')).toBeVisible();
  await expect(dialog.getByText('Enter a server host name or IP address.')).toBeVisible();

  await dialog.getByLabel('Name', { exact: true }).fill('Local SQL Server');
  await dialog.getByRole('radio', { name: 'Development' }).click();
  await dialog.getByLabel('Server', { exact: true }).fill(env.server);
  await dialog.getByLabel('Port', { exact: true }).fill(env.port);
  await dialog.getByLabel('Username', { exact: true }).fill(env.user);
  await dialog.getByLabel('Password', { exact: true }).fill(env.password);
  await expect(dialog.getByText('Enter a name.')).toBeHidden();
  await dialog.getByRole('button', { name: 'Advanced' }).click();
  if (env.trustCert) {
    // The test server's certificate is self-signed: without trust, testing fails with guidance.
    await dialog.getByRole('button', { name: 'Test connection' }).click();
    const failure = dialog.getByTestId('connection-result');
    await expect(failure).toHaveAttribute('data-state', 'error');
    await expect(failure).toContainText('certificate');
    await expect(failure).toContainText('Trust server certificate');
    await dialog.getByLabel('Trust server certificate').click();
    await expect(dialog.getByText('Certificate checks are off.')).toBeVisible();
  }

  await dialog.getByRole('button', { name: 'Test connection' }).click();
  const result = dialog.getByTestId('connection-result');
  await expect(result).toHaveAttribute('data-state', 'success');
  await expect(result).toContainText('Connection succeeded');
  await expect(result).toContainText(/SQL Server \d{4}/);
  await expect(result).toContainText(/\d+ ms/);
  // Testing never persists anything.
  expect(await invoke<unknown[]>(page, 'connections:list')).toEqual([]);

  await dialog.getByText('Remember password').click();
  await dialog.getByRole('button', { name: 'Advanced' }).click();
  await expect(result).toBeInViewport();
  await page.waitForTimeout(250); // chevron rotation
  await app!.screenshot('m2-connection-dialog-dark');
  await setTheme(page, 'light');
  await page.waitForTimeout(250); // let the ≤120ms color transitions finish
  await app!.screenshot('m2-connection-dialog-light');
  await setTheme(page, 'dark');
  await page.waitForTimeout(250);

  await dialog.getByLabel('Password', { exact: true }).press('Enter');
  await expect(dialog).toBeHidden();
  const connected = row(page, 'Local SQL Server');
  await expect(connected).toHaveAttribute('data-connection-state', 'connected');
  await expect(connected).toHaveAttribute('data-environment', 'development');
  await page.mouse.move(0, 0);
  await app!.screenshot('m2-connected-explorer');

  const profiles = await invoke<Array<{ name: string; hasSavedPassword: boolean; password?: unknown }>>(
    page,
    'connections:list',
  );
  expect(profiles).toHaveLength(1);
  expect(profiles[0]).toMatchObject({ name: 'Local SQL Server', hasSavedPassword: true, rememberPassword: true });
  expect(profiles[0]).not.toHaveProperty('password');

  await app!.close();
  app = undefined;

  const connectionsJson = await readFile(join(userDataDir, 'connections.json'), 'utf8');
  const credentialsJson = await readFile(join(userDataDir, 'credentials.json'), 'utf8');
  const log = await readFile(join(userDataDir, 'logs/main.log'), 'utf8').catch(() => '');
  for (const text of [connectionsJson, credentialsJson, log]) expect(text).not.toContain(env.password);
  expect(connectionsJson).toContain('Local SQL Server');
  const credentials = JSON.parse(credentialsJson) as { data: Record<string, { blob: string }> };
  const blobs = Object.values(credentials.data);
  expect(blobs).toHaveLength(1);
  expect(Buffer.from(blobs[0]!.blob, 'base64').toString('utf8')).not.toContain(env.password);

  // Relaunch: the profile and its saved password come back; connecting needs no prompt.
  const relaunched = await start();
  const restored = row(relaunched.page, 'Local SQL Server');
  await expect(restored).toHaveAttribute('data-connection-state', 'disconnected');
  const [view] = await invoke<Array<{ hasSavedPassword: boolean }>>(relaunched.page, 'connections:list');
  expect(view?.hasSavedPassword).toBe(true);
  await restored.dblclick();
  await expect(restored).toHaveAttribute('data-connection-state', 'connected');
  await expect(relaunched.page.getByTestId('password-prompt')).toHaveCount(0);
});

test('prompts for a password, reports login failures, and manages profiles from the context menu', async () => {
  const { page } = await start();
  await saveProfile(page, { name: 'Prompted', environment: 'staging' });
  await page.reload();
  await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]');

  const prompted = row(page, 'Prompted');
  await prompted.dblclick();
  const prompt = page.getByRole('dialog', { name: 'Connect to Prompted' });
  await expect(prompt).toBeVisible();
  await expect(prompt.getByLabel('Password', { exact: true })).toBeFocused();
  await prompt.getByLabel('Password', { exact: true }).fill('wrong-password');
  await prompt.getByLabel('Password', { exact: true }).press('Enter');
  await expect(prompt.getByRole('alert')).toContainText('Login failed for');
  await prompt.getByLabel('Password', { exact: true }).fill(env.password);
  await prompt.getByRole('button', { name: 'Connect' }).click();
  await expect(prompt).toBeHidden();
  await expect(prompted).toHaveAttribute('data-connection-state', 'connected');

  // Context menu: disconnect, duplicate, edit, remove.
  await prompted.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Disconnect' }).click();
  await expect(prompted).toHaveAttribute('data-connection-state', 'disconnected');

  await prompted.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Forget saved password' })).toBeDisabled();
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await expect(row(page, 'Prompted copy')).toBeVisible();

  await row(page, 'Prompted copy').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit…' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit connection' });
  await expect(edit.getByLabel('Name', { exact: true })).toHaveValue('Prompted copy');
  await edit.getByLabel('Name', { exact: true }).fill('Renamed copy');
  await edit.getByLabel('Name', { exact: true }).press('Enter');
  await expect(edit).toBeHidden();
  await expect(row(page, 'Renamed copy')).toBeVisible();

  await row(page, 'Renamed copy').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Remove…' }).click();
  const confirm = page.getByRole('dialog', { name: 'Remove connection' });
  await expect(confirm).toContainText('Remove “Renamed copy”?');
  await confirm.getByRole('button', { name: 'Remove' }).click();
  await expect(row(page, 'Renamed copy')).toHaveCount(0);
  await expect(page.getByTestId('connection-row')).toHaveCount(1);

  // A wrong password through the dialog's Test shows the mapped 18456 error inline.
  await prompted.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit…' }).click();
  await edit.getByLabel('Password', { exact: true }).fill('wrong-password');
  await edit.getByRole('button', { name: 'Test connection' }).click();
  const failure = edit.getByTestId('connection-result');
  await expect(failure).toHaveAttribute('data-state', 'error');
  await expect(failure).toContainText('Login failed for');
  await expect(failure).toContainText('SQL Server error 18456');
  await page.keyboard.press('Escape');
  await expect(edit).toBeHidden();
});

test('marks production connections with the environment rail and label', async () => {
  const { page } = await start();
  const prod = await saveProfile(
    page,
    { name: 'Orders (production)', environment: 'production', rememberPassword: true },
    env.password,
  );
  await saveProfile(page, { name: 'Orders (staging)', environment: 'staging' });
  await saveProfile(page, { name: 'Local scratch', environment: 'local' });
  await saveProfile(page, { name: 'Reporting', environment: 'custom', environmentColor: '#b48cf0' });
  await page.reload();
  await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]');

  await invoke(page, 'connections:connect', { id: prod.id });
  const production = row(page, 'Orders (production)');
  await expect(production).toHaveAttribute('data-connection-state', 'connected');
  await expect(production.getByTestId('connection-production-label')).toHaveText('Production');
  const rail = await production
    .getByTestId('connection-env-rail')
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(rail).toBe('rgb(239, 119, 119)');
  await expect(row(page, 'Orders (staging)').getByTestId('connection-production-label')).toHaveCount(0);
  await production.click();
  await page.mouse.move(0, 0);
  await app!.screenshot('m2-production-indicator');

  await production.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit…' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit connection' });
  await expect(edit.getByRole('radio', { name: 'Production' })).toHaveAttribute('data-state', 'on');
  await expect(edit.getByLabel('Password', { exact: true })).toHaveAttribute(
    'placeholder',
    'Saved — leave blank to keep',
  );
  await app!.screenshot('m2-production-dialog');
});

test('a cancelled password prompt never reports into the next profile’s prompt', async () => {
  // A server that accepts TCP but never answers: the login hangs until the connect timeout.
  const sockets = new Set<Socket>();
  const silent = createServer((socket) => sockets.add(socket));
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
  const port = (silent.address() as { port: number }).port;
  try {
    const { page } = await start();
    await saveProfile(page, {
      name: 'Silent',
      server: '127.0.0.1',
      port,
      connectTimeoutMs: 2000,
      environment: 'local',
    });
    await saveProfile(page, { name: 'Prompted', environment: 'staging' });
    await page.reload();
    await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]');

    await row(page, 'Silent').dblclick();
    const first = page.getByRole('dialog', { name: 'Connect to Silent' });
    await first.getByLabel('Password', { exact: true }).fill('anything');
    await first.getByLabel('Password', { exact: true }).press('Enter');
    await expect(row(page, 'Silent')).toHaveAttribute('data-connection-state', 'connecting');
    await page.keyboard.press('Escape');
    await expect(first).toBeHidden();

    await row(page, 'Prompted').dblclick();
    const second = page.getByRole('dialog', { name: 'Connect to Prompted' });
    await expect(second).toBeVisible();
    await expect(row(page, 'Silent')).toHaveAttribute('data-connection-state', 'error', { timeout: 15_000 });
    await page.waitForTimeout(200);
    await expect(second).toBeVisible();
    await expect(second.getByRole('alert')).toHaveCount(0);
    await expect(second.getByRole('button', { name: 'Connect' })).toBeEnabled();
  } finally {
    for (const socket of sockets) socket.destroy();
    silent.close();
  }
});

test('a connect that finishes after its dialog was cancelled leaves the next dialog open', async () => {
  // Forwards to the real server after a delay, so the login succeeds slowly.
  const sockets = new Set<Socket>();
  const slow = createServer((client) => {
    sockets.add(client);
    client.pause();
    setTimeout(() => {
      const upstream = tcpConnect(Number(env.port), env.server, () => {
        client.pipe(upstream).pipe(client);
        client.resume();
      });
      sockets.add(upstream);
      upstream.on('error', () => client.destroy());
      client.on('error', () => upstream.destroy());
    }, 1500);
  });
  await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve));
  const port = (slow.address() as { port: number }).port;
  try {
    const { page } = await start();
    await saveProfile(
      page,
      { name: 'Slow', server: '127.0.0.1', port, environment: 'local', rememberPassword: true },
      env.password,
    );
    await page.reload();
    await page.waitForSelector('[data-testid="app-shell"][data-ready="true"]');

    await row(page, 'Slow').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Edit…' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit connection' });
    await edit.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(row(page, 'Slow')).toHaveAttribute('data-connection-state', 'connecting');
    await edit.getByRole('button', { name: 'Cancel' }).click();
    await expect(edit).toBeHidden();

    await page.getByRole('button', { name: 'New connection' }).first().click();
    const next = page.getByRole('dialog', { name: 'New connection' });
    await next.getByLabel('Name', { exact: true }).fill('Typed but not saved');
    await expect(row(page, 'Slow')).toHaveAttribute('data-connection-state', 'connected', { timeout: 15_000 });
    await page.waitForTimeout(200);
    await expect(next).toBeVisible();
    await expect(next.getByLabel('Name', { exact: true })).toHaveValue('Typed but not saved');
  } finally {
    for (const socket of sockets) socket.destroy();
    slow.close();
  }
});
