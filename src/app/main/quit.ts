/**
 * Quit / window-close confirmation handshake.
 *
 * Main cannot see unsaved tabs or open transactions, so it asks the renderer ('app:quitRequested')
 * and waits for 'app:quitDecision'. The renderer answers 'quit' straight away when there is
 * nothing to lose, or 'pending' while its confirmation dialog is showing (no timeout then).
 * If the renderer does not answer within RESPONSE_TIMEOUT_MS (crashed, hung, still loading), main
 * falls back to a native dialog so the app can neither deadlock nor silently drop work.
 */
import { dialog, type BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { appQuitDecision, appQuitRequested } from '@app/contracts';
import type { MainContext } from './context';

export const RESPONSE_TIMEOUT_MS = 3000;

type Decision = 'quit' | 'cancel' | 'pending';

interface Pending {
  requestId: string;
  settle(decision: 'quit' | 'cancel'): void;
  markPending(): void;
}

export function createQuitGuard() {
  let ctx: MainContext | undefined;
  let active: Pending | undefined;
  let inFlight: Promise<boolean> | undefined;

  /** Ignored under e2e unless a test opts in, so Playwright's close() can never hang on a dialog. */
  const enabled = () => !!ctx && (!ctx.env.isE2E || process.env.SQLSTUDIO_E2E_QUIT_GUARD === '1');

  async function nativeFallback(win: BrowserWindow | null): Promise<boolean> {
    const options = {
      type: 'warning' as const,
      message: 'SQL Studio is not responding to the quit request.',
      detail: 'Quitting now may lose unsaved query text and roll back open transactions.',
      buttons: ['Cancel', 'Quit anyway'],
      defaultId: 0,
      cancelId: 0,
    };
    const result =
      win && !win.isDestroyed() ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
    return result.response === 1;
  }

  async function ask(context: MainContext): Promise<boolean> {
    const win = context.getMainWindow();
    if (!win || win.isDestroyed() || win.webContents.isLoading() || win.webContents.isCrashed()) return true;
    const requestId = randomUUID();
    const answer = await new Promise<'quit' | 'cancel' | 'timeout'>((resolve) => {
      let timer: NodeJS.Timeout | undefined = setTimeout(() => resolve('timeout'), RESPONSE_TIMEOUT_MS);
      active = {
        requestId,
        settle: (decision) => {
          clearTimeout(timer);
          resolve(decision);
        },
        markPending: () => {
          clearTimeout(timer);
          timer = undefined;
        },
      };
      context.emit(appQuitRequested, { requestId });
    });
    active = undefined;
    if (answer === 'timeout') {
      context.log.warn('app.quit_confirm_timeout');
      return nativeFallback(win);
    }
    return answer === 'quit';
  }

  return {
    attach(context: MainContext): void {
      ctx = context;
      context.handle(appQuitDecision, ({ requestId, decision }: { requestId: string; decision: Decision }) => {
        if (active?.requestId === requestId) {
          if (decision === 'pending') active.markPending();
          else active.settle(decision);
        }
        return null;
      });
    },

    /** Resolves true when closing/quitting may proceed. Concurrent calls share one prompt. */
    confirm(): Promise<boolean> {
      if (!ctx || !enabled()) return Promise.resolve(true);
      inFlight ??= ask(ctx).finally(() => {
        inFlight = undefined;
      });
      return inFlight;
    },
  };
}

export const quitGuard = createQuitGuard();
