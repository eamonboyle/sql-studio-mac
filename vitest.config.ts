import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

const alias = {
  '@app': resolve('src/app'),
  '@features': resolve('src/features'),
  '@shared': resolve('src/shared'),
};

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: 'unit',
          include: ['src/**/*.test.{ts,tsx}', 'tests/lint/**/*.test.ts'],
          exclude: ['node_modules/**', 'out/**'],
          environment: 'node',
        },
      },
      {
        resolve: { alias },
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          environment: 'node',
          setupFiles: ['tests/integration/setup.ts'],
          globalSetup: ['tests/integration/global-setup.ts'],
          testTimeout: 60_000,
          hookTimeout: 60_000,
          // One SQL Server; keep integration files serial to avoid cross-test interference.
          fileParallelism: false,
        },
      },
    ],
  },
});
