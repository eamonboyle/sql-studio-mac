/** Pure display helpers for history rows. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const dateFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const timestampFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

export function relativeTime(iso: string, now: number = Date.now()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return date.toString();
  const diff = Math.max(0, now - date.getTime());
  if (diff < MINUTE) return 'just now';
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} min ago`;
  if (diff < DAY) {
    const h = Math.floor(diff / HOUR);
    return `${h} ${h === 1 ? 'hour' : 'hours'} ago`;
  }
  if (diff < 7 * DAY) {
    const d = Math.floor(diff / DAY);
    return d === 1 ? 'yesterday' : `${d} days ago`;
  }
  return dateFormat.format(date);
}

export function absoluteTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? date.toString() : timestampFormat.format(date);
}

const clip = (t: string) => (t.length > 300 ? t.slice(0, 300) : t);

/**
 * Row title: the first line of code, skipping blank lines, `--` line comments and block comments;
 * falls back to the first comment line when the batch is only comments.
 */
export function firstLine(sql: string): string {
  let fallback = '';
  let inBlock = false;
  for (const [line] of sql.matchAll(/[^\r\n]+/g)) {
    let t = line.trim();
    if (!t) continue;
    if (inBlock) {
      const end = t.indexOf('*/');
      if (end === -1) continue;
      inBlock = false;
      t = t.slice(end + 2).trim();
    }
    while (t.startsWith('/*')) {
      fallback ||= t;
      const end = t.indexOf('*/', 2);
      if (end === -1) {
        inBlock = true;
        t = '';
        break;
      }
      t = t.slice(end + 2).trim();
    }
    if (!t) continue;
    if (t.startsWith('--')) {
      fallback ||= t;
      continue;
    }
    return clip(t);
  }
  return clip(fallback);
}
