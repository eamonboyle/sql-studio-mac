/**
 * Log sinks for the main process: console in dev, rotating file under <userData>/logs.
 */
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { formatRecord, type LogSink } from './logger';

const MAX_BYTES = 5 * 1024 * 1024;

export function createFileSink(logDir: string, fileName = 'main.log'): LogSink {
  mkdirSync(logDir, { recursive: true, mode: 0o700 });
  const file = join(logDir, fileName);
  let checked = 0;
  return (record) => {
    if (++checked % 200 === 1) {
      try {
        if (statSync(file).size > MAX_BYTES) renameSync(file, `${file}.1`);
      } catch {
        // File does not exist yet.
      }
    }
    appendFileSync(file, `${formatRecord(record)}\n`, { mode: 0o600 });
  };
}

export function createConsoleSink(): LogSink {
  return (record) => {
    const line = formatRecord(record);
    if (record.level === 'error') console.error(line);
    else if (record.level === 'warn') console.warn(line);
    else console.log(line);
  };
}

export function combineSinks(...sinks: LogSink[]): LogSink {
  return (record) => {
    for (const sink of sinks) {
      try {
        sink(record);
      } catch {
        // ignore individual sink failures
      }
    }
  };
}
