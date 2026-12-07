/**
 * Typed renderer-side IPC client.
 *
 *   const settings = await ipc.invoke(settingsGet);
 *   const off = ipc.on(settingsChanged, (s) => ...);
 *
 * Errors returned by main are thrown as IpcClientError (carrying the AppError fields).
 */
import type { AnyEventContract, AnyInvokeContract, OutputOf, PayloadOf, RawInputOf } from '../contract';
import type { SqlStudioBridge } from '../bridge';
import type { AppError, AppErrorKind } from '../../types';

export class IpcClientError extends Error {
  readonly code: string;
  readonly kind: AppErrorKind;
  readonly error: AppError;

  constructor(error: AppError) {
    super(error.message);
    this.name = 'IpcClientError';
    this.code = error.code;
    this.kind = error.kind;
    this.error = error;
  }
}

function bridge(): SqlStudioBridge {
  const b = (globalThis as { sqlStudio?: SqlStudioBridge }).sqlStudio;
  if (!b) throw new Error('SQL Studio preload bridge is not available.');
  return b;
}

type InvokeArgs<K extends AnyInvokeContract> =
  undefined extends RawInputOf<K> ? [input?: RawInputOf<K>] : [input: RawInputOf<K>];

async function invoke<K extends AnyInvokeContract>(contract: K, ...args: InvokeArgs<K>): Promise<OutputOf<K>> {
  const response = await bridge().invoke(contract.channel, args[0]);
  if (!response.ok) throw new IpcClientError(response.error);
  return response.value as OutputOf<K>;
}

function on<E extends AnyEventContract>(contract: E, listener: (payload: PayloadOf<E>) => void): () => void {
  return bridge().on(contract.channel, (p) => listener(p as PayloadOf<E>));
}

export const ipc = { invoke, on };

/** Platform reported by the preload ('darwin', 'win32', ...). */
export function platform(): string {
  return (globalThis as { sqlStudio?: SqlStudioBridge }).sqlStudio?.platform ?? 'unknown';
}
