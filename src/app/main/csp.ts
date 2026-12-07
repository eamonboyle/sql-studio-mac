/**
 * Content-Security-Policy for the renderer. Used by the Vite HTML transform (meta tag)
 * and by the main process (response header in production).
 *
 * - No remote origins anywhere: everything (Monaco, fonts, workers) is bundled locally.
 * - `style-src 'unsafe-inline'` is required by Monaco, which injects <style> elements and
 *   inline style attributes at runtime. Scripts stay strict in production.
 * - `worker-src 'self' blob:` allows Monaco's bundled editor worker.
 * - Dev only: Vite's React Refresh preamble is an inline module script and HMR uses a
 *   websocket, so dev adds 'unsafe-inline' scripts and ws: connect for localhost.
 */
export type CspMode = 'development' | 'production';

export function buildCsp(mode: CspMode): string {
  const isDev = mode === 'development';
  const directives: Record<string, string[]> = {
    'default-src': ["'none'"],
    'script-src': isDev ? ["'self'", "'unsafe-inline'"] : ["'self'"],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'data:', 'blob:'],
    'font-src': ["'self'", 'data:'],
    'worker-src': ["'self'", 'blob:'],
    'connect-src': isDev ? ["'self'", 'ws://localhost:*', 'http://localhost:*'] : ["'self'"],
    'object-src': ["'none'"],
    'frame-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(' ')}`)
    .join('; ');
}
