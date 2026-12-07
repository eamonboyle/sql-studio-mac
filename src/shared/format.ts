/**
 * Shared, isomorphic display formatters (no dependencies). Used by main (query messages) and the renderer
 * (status bar, results header, history) so durations and timestamps read the same everywhere.
 */

const pad = (n: number, width = 2) => String(Math.trunc(Math.abs(n))).padStart(width, '0');

/** '42 ms' below a second, '1.23 s' below a minute, then '1 min 05 s' / '1 h 02 min 05 s'. */
export function formatDuration(ms: number): string {
  const rounded = Math.round(Math.max(0, Number.isFinite(ms) ? ms : 0));
  if (rounded < 1000) return `${rounded} ms`;
  const centiseconds = Math.round(rounded / 10);
  if (centiseconds < 6000) return `${(centiseconds / 100).toFixed(2)} s`;
  const total = Math.round(rounded / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h} h ${pad(m)} min ${pad(s)} s` : `${m} min ${pad(s)} s`;
}

/** Local wall-clock time with its UTC offset, e.g. '2026-12-05T11:53:35.163+01:00' (SSMS "Completion time"). */
export function formatLocalTimestamp(d: Date): string {
  const offsetMin = -d.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  return (
    `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:` +
    `${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}${sign}${pad(offsetMin / 60)}:${pad(offsetMin % 60)}`
  );
}
