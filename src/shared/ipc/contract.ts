/**
 * IPC contract builders. Isomorphic: imported by feature contracts.ts files, the main-process
 * router and the renderer client. Never import electron or node modules here.
 *
 *   export const settingsGet = defineInvoke('settings:get', z.undefined(), output<Settings>());
 *   export const settingsChanged = defineEvent('settings:changed', payload<Settings>());
 */
import type { z } from 'zod';
import type { EventChannel, InvokeChannel } from './channels';

declare const phantom: unique symbol;
/** Compile-time-only type carrier. Has no runtime meaning. */
export interface Phantom<T> {
  readonly [phantom]?: T;
}

/** Declares the output type of an invoke contract: `output<Foo>()`. */
export function output<T>(): Phantom<T> {
  return {};
}

/** Declares the payload type of an event contract: `payload<Foo>()`. */
export function payload<T>(): Phantom<T> {
  return {};
}

export interface InvokeContract<C extends InvokeChannel = InvokeChannel, S extends z.ZodType = z.ZodType, O = unknown> {
  readonly kind: 'invoke';
  readonly channel: C;
  /** Validates renderer input in the main process. */
  readonly input: S;
  readonly output: Phantom<O>;
}

export interface EventContract<C extends EventChannel = EventChannel, P = unknown> {
  readonly kind: 'event';
  readonly channel: C;
  readonly payload: Phantom<P>;
}

/** Request/response channel (renderer -> main). The input schema is enforced in main. */
export function defineInvoke<const C extends InvokeChannel, S extends z.ZodType, O>(
  channel: C,
  input: S,
  out: Phantom<O>,
): InvokeContract<C, S, O> {
  return Object.freeze({ kind: 'invoke', channel, input, output: out });
}

/** Push channel (main -> renderer). Payloads come from trusted main code and are not re-validated. */
export function defineEvent<const C extends EventChannel, P>(channel: C, pay: Phantom<P>): EventContract<C, P> {
  return Object.freeze({ kind: 'event', channel, payload: pay });
}

/** Parsed input type (after zod defaults/transforms) as seen by the main handler. */
export type InputOf<K> = K extends InvokeContract<InvokeChannel, infer S, unknown> ? z.output<S> : never;
/** Input type the renderer must send (before zod defaults). */
export type RawInputOf<K> = K extends InvokeContract<InvokeChannel, infer S, unknown> ? z.input<S> : never;
export type OutputOf<K> = K extends InvokeContract<InvokeChannel, z.ZodType, infer O> ? O : never;
export type PayloadOf<K> = K extends EventContract<EventChannel, infer P> ? P : never;

export type AnyInvokeContract = InvokeContract<InvokeChannel, z.ZodType, unknown>;
export type AnyEventContract = EventContract<EventChannel, unknown>;
