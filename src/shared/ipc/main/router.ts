/**
 * Main-process IPC router. Every renderer -> main call goes through `handle()`, which:
 *   1. rejects senders that are not our trusted window/top frame/app origin,
 *   2. validates input with the contract's zod schema ('invalid_input' on failure),
 *   3. converts thrown errors into a serialisable AppError (no stack traces cross IPC).
 *
 * Main-only. Renderer code must never import this (enforced by ESLint).
 */
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import type { EventChannel, InvokeChannel } from '../channels';
import type { AnyEventContract, AnyInvokeContract, InputOf, OutputOf, PayloadOf } from '../contract';
import { INTERNAL_ERROR, IpcError, type IpcResponse } from '../errors';
import type { AppError } from '../../types';

export interface LoggerLike {
  info(event: string, meta?: Record<string, unknown>): void;
  warn(event: string, meta?: Record<string, unknown>): void;
  error(event: string, meta?: Record<string, unknown>): void;
}

export interface IpcMainLike {
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void;
  removeHandler(channel: string): void;
}

export interface HandlerContext {
  /** The (already validated) webContents that sent the request. */
  sender: WebContents;
}

export type Handler<K extends AnyInvokeContract> = (
  input: InputOf<K>,
  ctx: HandlerContext,
) => Promise<OutputOf<K>> | OutputOf<K>;

export type HandleFn = <K extends AnyInvokeContract>(contract: K, handler: Handler<K>) => void;
export type EmitFn = <E extends AnyEventContract>(event: E, payload: PayloadOf<E>) => void;

export interface IpcRouter {
  handle: HandleFn;
  emit: EmitFn;
  handledChannels(): ReadonlySet<InvokeChannel>;
  dispose(): void;
}

export interface RouterDeps {
  ipcMain: IpcMainLike;
  isTrustedSender(event: IpcMainInvokeEvent): boolean;
  /** Where events are delivered (normally just the main window). */
  getEventTargets(): WebContents[];
  log: LoggerLike;
}

const FORBIDDEN: AppError = Object.freeze({
  code: 'forbidden',
  kind: 'validation',
  message: 'Request rejected.',
});

export function createIpcRouter(deps: RouterDeps): IpcRouter {
  const handled = new Set<InvokeChannel>();

  const handle: HandleFn = (contract, handler) => {
    const channel = contract.channel;
    if (handled.has(channel)) throw new Error(`IPC handler already registered for ${channel}`);
    handled.add(channel);

    deps.ipcMain.handle(channel, async (event, rawInput): Promise<IpcResponse<unknown>> => {
      if (!deps.isTrustedSender(event)) {
        deps.log.warn('ipc.rejected_sender', { channel });
        return { ok: false, error: FORBIDDEN };
      }
      const parsed = contract.input.safeParse(rawInput);
      if (!parsed.success) {
        const first = parsed.error.issues[0];
        const where = first && first.path.length > 0 ? `${first.path.join('.')}: ` : '';
        deps.log.warn('ipc.invalid_input', { channel, issues: parsed.error.issues.length });
        return {
          ok: false,
          error: {
            code: 'invalid_input',
            kind: 'validation',
            message: `Invalid input for ${channel}. ${where}${first?.message ?? ''}`.trim(),
          },
        };
      }
      try {
        const value = await handler(parsed.data as never, { sender: event.sender });
        return { ok: true, value };
      } catch (err) {
        if (err instanceof IpcError) return { ok: false, error: err.toAppError() };
        deps.log.error('ipc.handler_failed', { channel, error: err });
        return { ok: false, error: INTERNAL_ERROR };
      }
    });
  };

  const emit: EmitFn = (event, payload) => {
    const channel: EventChannel = event.channel;
    for (const target of deps.getEventTargets()) {
      if (!target.isDestroyed()) target.send(channel, payload);
    }
  };

  return {
    handle,
    emit,
    handledChannels: () => handled,
    dispose() {
      for (const channel of handled) deps.ipcMain.removeHandler(channel);
      handled.clear();
    },
  };
}
