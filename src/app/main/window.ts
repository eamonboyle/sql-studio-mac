/**
 * Main window creation. All security-relevant webPreferences are explicit here.
 */
import { app, BrowserWindow } from 'electron';
import type { AppEnvironment, AppPaths } from './paths';

export const TITLEBAR_HEIGHT = 38;

export interface CreateWindowOptions {
  env: AppEnvironment;
  paths: AppPaths;
  backgroundColor: string;
  zoomFactor: number;
}

export function createMainWindow(options: CreateWindowOptions): BrowserWindow {
  const { env, paths } = options;
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 880,
    minHeight: 540,
    title: 'SQL Studio',
    show: false,
    // Hidden e2e windows still paint so screenshots work without stealing focus.
    paintWhenInitiallyHidden: true,
    backgroundColor: options.backgroundColor,
    titleBarStyle: 'hiddenInset',
    // Traffic lights (12px) vertically centred in the 38px title bar.
    trafficLightPosition: { x: 14, y: 13 },
    webPreferences: {
      preload: paths.preload,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      spellcheck: false,
      devTools: !app.isPackaged,
      backgroundThrottling: !env.isE2E,
      zoomFactor: options.zoomFactor,
    },
  });

  win.once('ready-to-show', () => {
    if (env.showWindow) win.show();
  });

  if (env.devServerUrl) {
    void win.loadURL(env.devServerUrl);
  } else {
    void win.loadFile(paths.rendererIndex);
  }
  return win;
}
