import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { defineEvent, defineInvoke, output, payload } from '../contract';
import { IpcError } from '../errors';
import { createIpcRouter, type IpcMainLike } from './router';
import { createSenderCheck, isTrustedUrl } from './sender';

type Listener = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

function fakeIpcMain() {
  const handlers = new Map<string, Listener>();
  const ipcMain: IpcMainLike = {
    handle: (channel, listener) => handlers.set(channel, listener),
    removeHandler: (channel) => handlers.delete(channel),
  };
  return { ipcMain, handlers };
}

const RENDERER = '/app/out/renderer/index.html';
const origin = { rendererFile: RENDERER };

function fakeEvent(opts: { id?: number; url?: string; subframe?: boolean } = {}): IpcMainInvokeEvent {
  return {
    sender: { id: opts.id ?? 1 } as WebContents,
    senderFrame: { url: opts.url ?? `file://${RENDERER}`, parent: opts.subframe ? {} : null },
  } as unknown as IpcMainInvokeEvent;
}

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

// Channels must be in the allowlist type; reuse real ones for the test contracts.
const echo = defineInvoke(
  'settings:update',
  z.object({ name: z.string().min(1), n: z.number().default(1) }),
  output<string>(),
);
const changed = defineEvent('settings:changed', payload<{ x: number }>());

function setup(handler: (input: { name: string; n: number }) => unknown = ({ name, n }) => `${name}:${n}`) {
  const { ipcMain, handlers } = fakeIpcMain();
  const router = createIpcRouter({
    ipcMain,
    isTrustedSender: createSenderCheck(origin, () => new Set([1])),
    getEventTargets: () => [],
    log,
  });
  router.handle(echo, handler as never);
  const call = (input: unknown, event = fakeEvent()) => handlers.get(echo.channel)!(event, input);
  return { router, call };
}

describe('ipc router handle()', () => {
  it('validates input with zod and applies defaults', async () => {
    const { call } = setup();
    await expect(call({ name: 'a' })).resolves.toEqual({ ok: true, value: 'a:1' });
  });

  it('rejects invalid input with a typed invalid_input error', async () => {
    const { call } = setup();
    const res = (await call({ name: '' })) as { ok: false; error: { code: string; kind: string; message: string } };
    expect(res.ok).toBe(false);
    expect(res.error.code).toBe('invalid_input');
    expect(res.error.kind).toBe('validation');
    expect(res.error.message).toContain('name');
  });

  it('rejects foreign senders: unknown webContents, sub-frames and other origins', async () => {
    const handler = vi.fn(() => 'nope');
    const { call } = setup(handler);
    for (const event of [
      fakeEvent({ id: 2 }),
      fakeEvent({ subframe: true }),
      fakeEvent({ url: 'https://evil.example/index.html' }),
      fakeEvent({ url: 'file:///tmp/other.html' }),
    ]) {
      await expect(call({ name: 'a' }, event)).resolves.toMatchObject({ ok: false, error: { code: 'forbidden' } });
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it('returns IpcError details but hides unexpected errors and stack traces', async () => {
    const typed = setup(() => {
      throw new IpcError({ code: 'login_failed', kind: 'connection', message: 'Login failed.', number: 18456 });
    });
    await expect(typed.call({ name: 'a' })).resolves.toEqual({
      ok: false,
      error: { code: 'login_failed', kind: 'connection', message: 'Login failed.', number: 18456 },
    });

    const crash = setup(() => {
      throw new Error('ECONNRESET at /Users/me/secret/path.ts:12');
    });
    const res = await crash.call({ name: 'a' });
    expect(JSON.stringify(res)).not.toContain('secret');
    expect(res).toMatchObject({ ok: false, error: { code: 'internal', kind: 'internal' } });
  });

  it('refuses duplicate registrations', () => {
    const { router } = setup();
    expect(() => router.handle(echo, () => 'x')).toThrow(/already registered/);
  });

  it('emits events only to live targets', () => {
    const send = vi.fn();
    const { ipcMain } = fakeIpcMain();
    const router = createIpcRouter({
      ipcMain,
      isTrustedSender: () => true,
      getEventTargets: () => [
        { isDestroyed: () => false, send } as unknown as WebContents,
        { isDestroyed: () => true, send } as unknown as WebContents,
      ],
      log,
    });
    router.emit(changed, { x: 1 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('settings:changed', { x: 1 });
  });
});

describe('isTrustedUrl', () => {
  it('accepts only the dev server origin in dev', () => {
    const dev = { devServerUrl: 'http://localhost:5173', rendererFile: RENDERER };
    expect(isTrustedUrl('http://localhost:5173/#/x', dev)).toBe(true);
    expect(isTrustedUrl('http://localhost:5174/', dev)).toBe(false);
    expect(isTrustedUrl(`file://${RENDERER}`, dev)).toBe(false);
  });
  it('accepts only our bundled index.html in production', () => {
    expect(isTrustedUrl(`file://${RENDERER}#tab`, origin)).toBe(true);
    expect(isTrustedUrl('file:///app/out/renderer/other.html', origin)).toBe(false);
    expect(isTrustedUrl('not a url', origin)).toBe(false);
  });
});
