/**
 * Preload: the ONLY bridge between the sandboxed renderer and the main process.
 *
 * Rules: no node modules, no zod, nothing but contextBridge/ipcRenderer and the frozen
 * channel allowlist. Never expose ipcRenderer itself or pass the IPC event object through.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { EVENT_CHANNELS, INVOKE_CHANNELS } from '../../shared/ipc/channels';
import type { SqlStudioBridge } from '../../shared/ipc/bridge';
import type { IpcResponse } from '../../shared/ipc/errors';

const invokeAllowed: ReadonlySet<string> = new Set<string>(INVOKE_CHANNELS);
const eventAllowed: ReadonlySet<string> = new Set<string>(EVENT_CHANNELS);

function rejected(channel: unknown): IpcResponse<never> {
  return {
    ok: false,
    error: {
      code: 'channel_not_allowed',
      kind: 'validation',
      message: `IPC channel is not allowed: ${String(channel).slice(0, 64)}`,
    },
  };
}

const api: SqlStudioBridge = {
  platform: process.platform,
  invoke(channel, input) {
    if (typeof channel !== 'string' || !invokeAllowed.has(channel)) {
      return Promise.resolve(rejected(channel));
    }
    return ipcRenderer.invoke(channel, input) as Promise<IpcResponse<unknown>>;
  },
  on(channel, listener) {
    if (typeof channel !== 'string' || !eventAllowed.has(channel) || typeof listener !== 'function') {
      throw new Error(`IPC event is not allowed: ${String(channel).slice(0, 64)}`);
    }
    const wrapped = (_event: IpcRendererEvent, payload: unknown) => listener(payload);
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('sqlStudio', Object.freeze(api));
