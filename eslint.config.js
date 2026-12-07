// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import { builtinModules } from 'node:module';

/**
 * Process boundaries (see docs/architecture.md):
 *   renderer  = src/app/renderer/**, src/features/<f>/renderer/**, src/shared/ui/**, src/shared/ipc/renderer/**
 *   main      = src/app/main/**, src/features/<f>/main/**, src/shared/ipc/main/**
 *   isomorphic= src/features/<f>/contracts.ts, src/app/contracts.ts, src/shared/{ipc,types,sql}/*.ts, src/shared/*.ts
 *   preload   = src/app/preload/** (sandboxed: electron + channel list only)
 */
const nodeBuiltins = [...builtinModules, ...builtinModules.map((m) => `node:${m}`), 'node:*'];

const mainPaths = [
  '**/main',
  '**/main/**',
  '@app/main/**',
  '@shared/ipc/main/**',
  '@features/*/main',
  '@features/*/main/**',
];
const rendererPaths = [
  '**/renderer',
  '**/renderer/**',
  '@app/renderer/**',
  '@shared/ui',
  '@shared/ui/**',
  '@shared/ipc/renderer/**',
  '@features/*/renderer',
  '@features/*/renderer/**',
];
const privilegedPackages = [
  'electron',
  'electron/**',
  'tedious',
  'tedious/**',
  'exceljs',
  'exceljs/**',
  'dotenv',
  'fs-extra',
];

/** @param {string} message @param {string[]} group */
const ban = (message, group) => ({ group, message });

const rendererRestrictions = {
  patterns: [
    ban('Renderer code cannot import main-process modules. Add an IPC contract instead.', mainPaths),
    ban('Renderer code cannot use Node/Electron/driver modules. Go through window.sqlStudio via ipc.invoke().', [
      ...privilegedPackages,
      ...nodeBuiltins,
    ]),
  ],
};

const mainRestrictions = {
  patterns: [
    ban('Main-process code cannot import renderer modules (React, DOM, stores).', [
      ...rendererPaths,
      'react',
      'react-dom',
      'react-dom/**',
      'zustand',
      'monaco-editor',
      'monaco-editor/**',
      'radix-ui',
      'lucide-react',
    ]),
  ],
};

const isomorphicRestrictions = {
  patterns: [
    ban('Contracts/shared isomorphic modules may only import zod, other contracts and src/shared types.', [
      ...mainPaths,
      ...rendererPaths,
      ...privilegedPackages,
      ...nodeBuiltins,
      'react',
      'react/**',
      'zustand',
    ]),
  ],
};

export default tseslint.config(
  {
    ignores: [
      'out/**',
      'dist/**',
      'release/**',
      'node_modules/**',
      'artifacts/**',
      'coverage/**',
      'playwright-report/**',
      'test-results/**',
      // Owned by the SQL fixtures agent; linted by its own checks.
      'scripts/db/**',
      'tests/fixtures/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { ecmaVersion: 2023, sourceType: 'module' },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      'no-console': 'off',
    },
  },
  // Node-side files.
  {
    files: [
      'src/app/main/**',
      'src/features/*/main/**',
      'src/shared/ipc/main/**',
      'tests/**',
      'scripts/**',
      '*.config.{ts,js,mjs}',
      'eslint.config.js',
    ],
    languageOptions: { globals: { ...globals.node } },
  },
  // Renderer: React + browser only.
  {
    files: ['src/app/renderer/**', 'src/features/*/renderer/**', 'src/shared/ui/**', 'src/shared/ipc/renderer/**'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'no-restricted-imports': ['error', rendererRestrictions],
    },
  },
  // Main: no renderer imports.
  {
    files: ['src/app/main/**', 'src/features/*/main/**', 'src/shared/ipc/main/**'],
    rules: { 'no-restricted-imports': ['error', mainRestrictions] },
  },
  // Isomorphic contracts + shared helpers.
  {
    files: [
      'src/features/*/contracts.ts',
      'src/app/contracts.ts',
      'src/shared/*.ts',
      'src/shared/ipc/*.ts',
      'src/shared/types/**',
      'src/shared/sql/**',
    ],
    ignores: ['**/*.test.ts'],
    rules: { 'no-restricted-imports': ['error', isomorphicRestrictions] },
  },
  // Preload: sandboxed, electron + shared channel list only.
  {
    files: ['src/app/preload/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ban('The sandboxed preload may only import electron and src/shared/ipc/{channels,bridge,errors}.', [
              ...nodeBuiltins,
              'zod',
              'tedious',
              'exceljs',
              '@features/**',
              '**/features/**',
              '**/renderer/**',
              '**/main/**',
            ]),
          ],
        },
      ],
    },
  },
);
