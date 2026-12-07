/** Shared plumbing for the CSV/XLSX writers (Node only): row sources, abort handling, atomic file output. */
import { randomBytes } from 'node:crypto';
import { createWriteStream, type WriteStream } from 'node:fs';
import { rename, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { once } from 'node:events';
import type { CellValue } from '@features/query-execution/contracts';

/** A whole result in memory, or chunks of rows (e.g. paged out of the result store). */
export type RowSource = CellValue[][] | AsyncIterable<CellValue[][]>;

export interface WriteProgress {
  rowsWritten: number;
  /** Zero-based sheet index (xlsx only). */
  sheetIndex?: number;
}

export type ProgressCallback = (p: WriteProgress) => void;

export function abortError(): Error {
  const e = new Error('Export cancelled');
  e.name = 'AbortError';
  return e;
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

export async function* chunksOf(rows: RowSource): AsyncGenerator<CellValue[][]> {
  if (Array.isArray(rows)) {
    yield rows;
    return;
  }
  yield* rows;
}

/** Unique sibling temp path so rename() stays on one filesystem (atomic). */
export function tempPathFor(filePath: string): string {
  return join(dirname(filePath), `.${basename(filePath)}.${randomBytes(6).toString('hex')}.tmp`);
}

export interface AtomicTarget {
  tempPath: string;
  stream: WriteStream;
  /** Resolves once the stream is fully flushed and closed. */
  finish(): Promise<void>;
  /** Moves the temp file onto the destination. */
  commit(): Promise<void>;
  /** Idempotent; removes the temp file and never touches the destination. */
  discard(): Promise<void>;
}

export function openAtomic(filePath: string): AtomicTarget {
  const tempPath = tempPathFor(filePath);
  const stream = createWriteStream(tempPath, { flags: 'wx' });
  // Errors are surfaced through the awaited paths; this keeps late errors from becoming uncaught.
  stream.on('error', () => undefined);
  let discarded = false;
  return {
    tempPath,
    stream,
    async finish() {
      if (stream.writableFinished || stream.closed) return;
      const done = once(stream, 'close');
      if (!stream.writableEnded) stream.end();
      await done;
    },
    async commit() {
      await rename(tempPath, filePath);
    },
    async discard() {
      if (discarded) return;
      discarded = true;
      stream.destroy();
      if (!stream.closed) await once(stream, 'close').catch(() => undefined);
      await unlink(tempPath).catch(() => undefined);
    },
  };
}

/** Writes with backpressure. Rejects if the stream errored. */
export async function writeChunk(stream: WriteStream, data: string): Promise<number> {
  if (stream.destroyed) throw stream.errored ?? new Error('Output stream closed');
  const bytes = Buffer.byteLength(data);
  if (!stream.write(data)) await once(stream, 'drain');
  return bytes;
}
