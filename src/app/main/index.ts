/**
 * Main process entry: environment -> logging -> security -> IPC -> menu -> window.
 */
import { app, BrowserWindow, ipcMain, Menu, nativeTheme } from 'electron';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createIpcRouter } from '@shared/ipc/main/router';
import { createSenderCheck, type TrustedOrigin } from '@shared/ipc/main/sender';
import { loadSettings, windowBackground } from '@features/settings/main';
import type { MainContext } from './context';
import { registerAllIpc } from './ipc';
import { combineSinks, createConsoleSink, createFileSink } from './log-sinks';
import { createLogger } from './logger';
import { buildMenu } from './menu';
import { quitGuard } from './quit';
import { configureEnvironment, resolvePaths } from './paths';
import { applySecurityPolicy } from './security';
import { createJsonStorage } from './storage';
import { createMainWindow } from './window';

const env = configureEnvironment();
const paths = resolvePaths(dirname(fileURLToPath(import.meta.url)));
const log = createLogger(
  env.isDev ? combineSinks(createConsoleSink(), createFileSink(paths.logs)) : createFileSink(paths.logs),
  { minLevel: env.isDev ? 'debug' : 'info' },
);

const origin: TrustedOrigin = { devServerUrl: env.devServerUrl, rendererFile: paths.rendererIndex };
applySecurityPolicy({ origin, log, isDev: env.isDev });

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
const trustedWebContents = new Set<number>();
const shutdownTasks: Array<() => Promise<void> | void> = [];

process.on('uncaughtException', (err) => log.error('main.uncaught_exception', { error: err }));
process.on('unhandledRejection', (err) => log.error('main.unhandled_rejection', { error: err }));

async function openMainWindow(zoomFactor: number): Promise<void> {
  const win = createMainWindow({ env, paths, backgroundColor: windowBackground(), zoomFactor });
  const id = win.webContents.id;
  trustedWebContents.add(id);
  let closeApproved = false;
  win.on('close', (event) => {
    if (closeApproved || quitConfirmed) return;
    event.preventDefault();
    void quitGuard.confirm().then((ok) => {
      if (!ok || win.isDestroyed()) return;
      closeApproved = true;
      win.close();
    });
  });
  win.on('closed', () => {
    trustedWebContents.delete(id);
    if (mainWindow === win) mainWindow = null;
  });
  mainWindow = win;
}

async function start(): Promise<void> {
  log.info('app.start', { version: app.getVersion(), e2e: env.isE2E, dev: env.isDev });
  const storage = createJsonStorage(paths.userData, (event, meta) => log.warn(event, meta));

  const settings = await loadSettings(storage);
  nativeTheme.themeSource = settings.theme;

  const router = createIpcRouter({
    ipcMain,
    isTrustedSender: createSenderCheck(origin, () => trustedWebContents),
    getEventTargets: () => (mainWindow && !mainWindow.isDestroyed() ? [mainWindow.webContents] : []),
    log,
  });

  const ctx: MainContext = {
    handle: router.handle,
    emit: router.emit,
    log,
    storage,
    paths,
    env,
    getMainWindow: () => mainWindow,
    onShutdown: (task) => shutdownTasks.push(task),
  };

  await registerAllIpc(ctx, router.handledChannels);
  Menu.setApplicationMenu(buildMenu({ emit: router.emit, isDev: env.isDev }));
  await openMainWindow(settings.appZoom);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void loadSettings(storage).then((s) => openMainWindow(s.appZoom));
    }
  });
}

let shuttingDown = false;
let quitConfirmed = false;
app.on('before-quit', (event) => {
  if (!quitConfirmed) {
    event.preventDefault();
    void quitGuard.confirm().then((ok) => {
      if (!ok) return;
      quitConfirmed = true;
      app.quit();
    });
    return;
  }
  if (shuttingDown || shutdownTasks.length === 0) return;
  event.preventDefault();
  shuttingDown = true;
  const timeout = new Promise<void>((resolve) => setTimeout(resolve, 3000));
  void Promise.race([Promise.allSettled(shutdownTasks.map((task) => task())), timeout]).finally(() => app.quit());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app
  .whenReady()
  .then(start)
  .catch((err: unknown) => {
    log.error('app.start_failed', { error: err });
    app.quit();
  });
