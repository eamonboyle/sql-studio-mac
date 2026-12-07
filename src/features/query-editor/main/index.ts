/**
 * query-editor - main process: SQL file open/save through native dialogs.
 *
 * Security: the renderer never names a path on its own. Paths enter the allowlist only when the
 * user picks them in an open/save dialog; the allowlist is persisted (query-editor-files.json, in
 * main only) so restored tabs can re-read their files. Logs never include paths or SQL text.
 */
import { app, dialog, type OpenDialogOptions, type SaveDialogOptions } from 'electron';
import { basename, dirname, join } from 'node:path';
import type { MainContext } from '@app/main/context';
import { queryEditorOpenFile, queryEditorReadFile, queryEditorSaveFile, queryEditorSaveFileAs } from '../contracts';
import { FileAllowlist, readSqlFile, suggestedFileName, writeTextAtomic } from './files';

export const FILES_STORE = 'query-editor-files.json';
const FILES_VERSION = 1;

const SQL_FILTERS = [
  { name: 'SQL files', extensions: ['sql'] },
  { name: 'All files', extensions: ['*'] },
];

export async function registerQueryEditorIpc(ctx: MainContext): Promise<void> {
  const stored = await ctx.storage.readJson<{ paths: string[] }>(FILES_STORE, {
    version: FILES_VERSION,
    fallback: () => ({ paths: [] }),
    parse: (data) => {
      const paths = (data as { paths?: unknown } | null)?.paths;
      return Array.isArray(paths) ? { paths: paths.filter((p): p is string => typeof p === 'string') } : undefined;
    },
  });
  const allowlist = new FileAllowlist(stored.data.paths);
  let lastDirectory: string | undefined;

  const remember = async (path: string) => {
    allowlist.add(path);
    lastDirectory = dirname(path);
    await ctx.storage.writeJsonAtomic(FILES_STORE, { paths: allowlist.toJSON() }, FILES_VERSION);
  };

  ctx.handle(queryEditorOpenFile, async () => {
    const win = ctx.getMainWindow();
    const options: OpenDialogOptions = {
      title: 'Open SQL file',
      properties: ['openFile'],
      filters: SQL_FILTERS,
      ...(lastDirectory ? { defaultPath: lastDirectory } : {}),
    };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    const chosen = result.filePaths[0];
    if (result.canceled || !chosen) return null;
    const file = await readSqlFile(chosen);
    await remember(file.path);
    ctx.log.info('query-editor.file_opened', { chars: file.text.length });
    return file;
  });

  ctx.handle(queryEditorReadFile, async ({ path }) => {
    if (!allowlist.has(path)) return null;
    try {
      return await readSqlFile(allowlist.require(path));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  });

  ctx.handle(queryEditorSaveFile, async ({ path, text }) => {
    const target = allowlist.require(path);
    await writeTextAtomic(target, text);
    ctx.log.info('query-editor.file_saved', { chars: text.length });
    return { path: target, name: basename(target) };
  });

  ctx.handle(queryEditorSaveFileAs, async ({ text, suggestedName }) => {
    const win = ctx.getMainWindow();
    const options: SaveDialogOptions = {
      title: 'Save SQL file',
      defaultPath: join(lastDirectory ?? app.getPath('documents'), suggestedFileName(suggestedName)),
      filters: SQL_FILTERS,
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    };
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return null;
    const target = result.filePath;
    await writeTextAtomic(target, text);
    await remember(target);
    ctx.log.info('query-editor.file_saved', { chars: text.length, saveAs: true });
    return { path: target, name: basename(target) };
  });
}
