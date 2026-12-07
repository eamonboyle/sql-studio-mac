/**
 * Proves the ESLint process-boundary rules actually fire (renderer ↛ main/node/electron/tedious,
 * main ↛ renderer, contracts stay isomorphic, preload stays sandbox-safe).
 */
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const eslint = new ESLint({ cwd: process.cwd() });

async function restrictedImportErrors(filePath: string, code: string): Promise<number> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? []).filter((m) => m.ruleId === 'no-restricted-imports').length;
}

const cases: Array<[file: string, code: string]> = [
  ['src/features/connections/renderer/Bad.tsx', "import { registerConnectionsIpc } from '../main';"],
  ['src/features/connections/renderer/Bad.tsx', "import { x } from '@features/query-execution/main/session';"],
  ['src/app/renderer/Bad.tsx', "import { ipcRenderer } from 'electron';"],
  ['src/app/renderer/Bad.tsx', "import { readFile } from 'node:fs/promises';"],
  ['src/app/renderer/Bad.tsx', "import fs from 'fs';"],
  ['src/shared/ui/Bad.tsx', "import { Connection } from 'tedious';"],
  ['src/features/exports/renderer/Bad.ts', "import ExcelJS from 'exceljs';"],
  ['src/features/exports/renderer/Bad.ts', "import { createLogger } from '@app/main/logger';"],
  ['src/features/connections/main/Bad.ts', "import { useConnectionsStore } from '../renderer';"],
  ['src/features/connections/main/Bad.ts', "import { create } from 'zustand';"],
  ['src/features/connections/contracts.ts', "import { app } from 'electron';"],
  ['src/features/connections/contracts.ts', "import { join } from 'node:path';"],
  ['src/app/preload/index.ts', "import { z } from 'zod';"],
];

describe('process boundary lint rules', () => {
  it.each(cases)('%s rejects: %s', async (file, code) => {
    expect(await restrictedImportErrors(file, code)).toBeGreaterThan(0);
  });

  it('allows the sanctioned imports', async () => {
    expect(
      await restrictedImportErrors(
        'src/features/connections/renderer/Ok.tsx',
        "import { ipc } from '@shared/ipc/renderer/client';\nimport { connectionsList } from '../contracts';",
      ),
    ).toBe(0);
    expect(
      await restrictedImportErrors(
        'src/features/connections/main/Ok.ts',
        "import { Connection } from 'tedious';\nimport { join } from 'node:path';",
      ),
    ).toBe(0);
    expect(
      await restrictedImportErrors(
        'src/features/connections/contracts.ts',
        "import { z } from 'zod';\nimport { defineInvoke } from '@shared/ipc/contract';",
      ),
    ).toBe(0);
  });
});
