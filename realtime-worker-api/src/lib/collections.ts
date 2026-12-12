/** Shared collection, CSV, and SQL LIKE helpers for the Worker API. */

/** Split an array into batches small enough to stay under D1's 100-bind-parameter limit. */
export function chunkArray<T>(items: readonly T[], size = 80): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

/** Escape a CSV cell value and neutralize formula injection prefixes (`= + - @ \t \r`). */
export function escapeCsvCell(raw: unknown, alwaysQuote = false): string {
  if (raw === null || raw === undefined) return "";
  const base = String(raw);
  const neutralized = /^[=+\-@\t\r]/.test(base) ? `'${base}` : base;
  const escaped = neutralized.replace(/"/g, '""');
  return alwaysQuote || /[",\n\r]/.test(escaped) ? `"${escaped}"` : escaped;
}

/** Escape `%`, `_`, and `\` so literal characters in SQLite `LIKE ... ESCAPE '\\'` don't act as wildcards. */
export function escapeLikePattern(raw: string): string {
  return raw
    .replace(/\\/g, "\\\\")
    .replace(/%/g, "\\%")
    .replace(/_/g, "\\_");
}
