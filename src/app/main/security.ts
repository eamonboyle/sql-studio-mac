/**
 * App-wide Electron hardening. Call `applySecurityPolicy()` before creating any window.
 */
import { app, session, shell, type Session, type WebContents } from 'electron';
import { buildCsp } from './csp';
import type { Logger } from './logger';
import { isTrustedUrl, type TrustedOrigin } from '@shared/ipc/main/sender';

/** Only plain https links may ever leave the app, and only via the OS browser. */
export function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.username === '' && parsed.password === '';
  } catch {
    return false;
  }
}

export async function openExternalSafe(url: string, log: Logger): Promise<boolean> {
  if (!isSafeExternalUrl(url)) {
    log.warn('security.external_url_blocked');
    return false;
  }
  // Automated runs must never launch the user's browser.
  if (!app.isPackaged && process.env.SQLSTUDIO_E2E === '1') {
    log.info('security.external_url_suppressed_e2e');
    return false;
  }
  await shell.openExternal(url);
  return true;
}

/** Permissions the renderer may use. Everything else (camera, geolocation, notifications...) is denied. */
const ALLOWED_PERMISSIONS = new Set<string>(['clipboard-sanitized-write']);

function hardenSession(ses: Session, log: Logger, isDev: boolean): void {
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    const allowed = ALLOWED_PERMISSIONS.has(permission);
    if (!allowed) log.warn('security.permission_denied', { permission });
    callback(allowed);
  });
  ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));

  if (!isDev) {
    const csp = buildCsp('production');
    ses.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [csp],
          'X-Content-Type-Options': ['nosniff'],
        },
      });
    });
  }
}

function hardenWebContents(contents: WebContents, origin: TrustedOrigin, log: Logger): void {
  contents.on('will-navigate', (event, url) => {
    if (url !== contents.getURL()) {
      event.preventDefault();
      log.warn('security.navigation_blocked');
    }
  });
  contents.on('will-redirect', (event, url) => {
    if (!isTrustedUrl(url, origin)) {
      event.preventDefault();
      log.warn('security.redirect_blocked');
    }
  });
  contents.on('will-attach-webview', (event) => {
    event.preventDefault();
    log.warn('security.webview_blocked');
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void openExternalSafe(url, log);
    else log.warn('security.window_open_blocked');
    return { action: 'deny' };
  });
}

export function applySecurityPolicy(options: { origin: TrustedOrigin; log: Logger; isDev: boolean }): void {
  // Every renderer is sandboxed, even if a future window forgets to ask for it.
  app.enableSandbox();

  app.on('web-contents-created', (_event, contents) => {
    hardenWebContents(contents, options.origin, options.log);
  });

  void app.whenReady().then(() => {
    hardenSession(session.defaultSession, options.log, options.isDev);
  });
}
