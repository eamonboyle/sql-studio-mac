/**
 * Serves the renderer from a Vite dev server (React development build, StrictMode double-invoked effects,
 * as in `pnpm dev`) so e2e tests can catch dev-only lifecycle bugs. Launch the app against it with
 * `launchApp({ env: { ELECTRON_RENDERER_URL: dev.url } })`. Main/preload still come from `out/` (build first).
 */
import { createServer, type InlineConfig, type ViteDevServer } from 'vite';
import { join } from 'node:path';
import { ROOT } from './app';

export interface DevRenderer {
  url: string;
  close(): Promise<void>;
}

export async function startDevRenderer(port = 5199): Promise<DevRenderer> {
  const mod = (await import(join(ROOT, 'electron.vite.config.ts'))) as { default: unknown };
  const cfg = mod.default as
    | { renderer: InlineConfig }
    | ((env: { command: 'serve'; mode: string }) => Promise<{ renderer: InlineConfig }> | { renderer: InlineConfig });
  const resolved = typeof cfg === 'function' ? await cfg({ command: 'serve', mode: 'development' }) : cfg;
  const server: ViteDevServer = await createServer({
    ...resolved.renderer,
    configFile: false,
    mode: 'development',
    logLevel: 'warn',
    server: { port, strictPort: true },
  });
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (!url) throw new Error('Vite dev server did not report a URL');
  return { url, close: () => server.close() };
}
