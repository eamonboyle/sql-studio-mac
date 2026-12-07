/**
 * Shape of `window.sqlStudio`, the only API the preload exposes to the renderer.
 * Renderer code should not use this directly - use `ipc` from '@shared/ipc/renderer/client'.
 */
import type { EventChannel, InvokeChannel } from './channels';
import type { IpcResponse } from './errors';

export interface SqlStudioBridge {
  readonly platform: string;
  invoke(channel: InvokeChannel, input?: unknown): Promise<IpcResponse<unknown>>;
  /** Returns an unsubscribe function. */
  on(channel: EventChannel, listener: (payload: unknown) => void): () => void;
}
