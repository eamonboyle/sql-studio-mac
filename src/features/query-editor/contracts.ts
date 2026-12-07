/**
 * query-editor contracts. Isomorphic: zod + types only.
 *
 * SQL files: main shows the native dialogs and remembers which paths the user chose (opened or
 * "Save as"). The renderer can only re-read or save to remembered paths — it can never name an
 * arbitrary file. No generic fs channel.
 */
import { z } from 'zod';
import { defineInvoke, output } from '@shared/ipc/contract';

/** Largest .sql file we open (bytes on disk). */
export const MAX_SQL_FILE_BYTES = 20 * 1024 * 1024;
/** Largest text we save (UTF-16 code units, roughly matches the open cap). */
export const MAX_SQL_TEXT_LENGTH = 20_000_000;

export interface SqlFile {
  /** Absolute path chosen through a native dialog. */
  path: string;
  /** File name for the tab title. */
  name: string;
  /** Decoded UTF-8 (BOM stripped) or UTF-16 (BOM) text. */
  text: string;
}

export interface SavedFile {
  path: string;
  name: string;
}

const PathSchema = z.string().min(1).max(4096);
const TextSchema = z.string().max(MAX_SQL_TEXT_LENGTH);

/** Native open dialog (.sql). null when cancelled. */
export const queryEditorOpenFile = defineInvoke('query-editor:openFile', z.undefined(), output<SqlFile | null>());

/** Re-reads a previously chosen file (workspace restore). null when it no longer exists or isn't allowed. */
export const queryEditorReadFile = defineInvoke(
  'query-editor:readFile',
  z.object({ path: PathSchema }),
  output<SqlFile | null>(),
);

/** Atomically writes a previously chosen path. Fails with 'file_not_allowed' for any other path. */
export const queryEditorSaveFile = defineInvoke(
  'query-editor:saveFile',
  z.object({ path: PathSchema, text: TextSchema }),
  output<SavedFile>(),
);

/** Native save dialog, then atomic write. null when cancelled. */
export const queryEditorSaveFileAs = defineInvoke(
  'query-editor:saveFileAs',
  z.object({ text: TextSchema, suggestedName: z.string().max(255).optional() }),
  output<SavedFile | null>(),
);
