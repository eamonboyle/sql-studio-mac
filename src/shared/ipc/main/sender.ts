/**
 * Sender validation for IPC. A request is trusted only when it comes from:
 *   - a webContents we created (the main window),
 *   - its top-level frame (no iframes),
 *   - our own origin: the Vite dev server origin in dev, or our bundled index.html via file:// in production.
 */
import { pathToFileURL } from 'node:url';
import type { IpcMainInvokeEvent } from 'electron';

export interface TrustedOrigin {
  /** Dev server URL (ELECTRON_RENDERER_URL) when running `pnpm dev`. */
  devServerUrl?: string | undefined;
  /** Absolute path to the bundled renderer index.html (production). */
  rendererFile: string;
}

export function isTrustedUrl(url: string, origin: TrustedOrigin): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (origin.devServerUrl) {
    return parsed.origin === new URL(origin.devServerUrl).origin;
  }
  return parsed.protocol === 'file:' && parsed.pathname === pathToFileURL(origin.rendererFile).pathname;
}

export function createSenderCheck(
  origin: TrustedOrigin,
  trustedWebContentsIds: () => ReadonlySet<number>,
): (event: IpcMainInvokeEvent) => boolean {
  return (event) => {
    if (!trustedWebContentsIds().has(event.sender.id)) return false;
    const frame = event.senderFrame;
    if (!frame || frame.parent !== null) return false;
    return isTrustedUrl(frame.url, origin);
  };
}
