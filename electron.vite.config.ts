import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin } from 'vite';
import { buildCsp } from './src/app/main/csp';

const alias = {
  '@app': resolve('src/app'),
  '@features': resolve('src/features'),
  '@shared': resolve('src/shared'),
};

/**
 * Injects the Content-Security-Policy meta tag. Production gets the strict policy;
 * dev relaxes script/connect only as far as Vite HMR + React Refresh require.
 */
function cspPlugin(): Plugin {
  let isDev = false;
  return {
    name: 'sqlstudio:csp',
    configResolved(config) {
      isDev = config.command === 'serve';
    },
    transformIndexHtml(html) {
      const policy = buildCsp(isDev ? 'development' : 'production');
      return html.replace('<!-- CSP -->', `<meta http-equiv="Content-Security-Policy" content="${policy}" />`);
    },
  };
}

export default defineConfig({
  main: {
    resolve: { alias },
    build: {
      rolldownOptions: {
        input: { index: resolve('src/app/main/index.ts') },
      },
    },
  },
  preload: {
    resolve: { alias },
    build: {
      // Sandboxed preloads cannot load node_modules or ESM: bundle everything into one CJS file.
      externalizeDeps: false,
      rolldownOptions: {
        input: { index: resolve('src/app/preload/index.ts') },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: resolve('src/app/renderer'),
    resolve: { alias },
    plugins: [react(), tailwindcss(), cspPlugin()],
    worker: { format: 'es' },
    build: {
      minify: true,
      // Monaco is one large chunk by design; it is loaded from disk, not the network.
      chunkSizeWarningLimit: 6000,
      rolldownOptions: {
        input: { index: resolve('src/app/renderer/index.html') },
      },
    },
  },
});
