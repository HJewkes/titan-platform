/** C0, DEL and C1 make a terminal act instead of print; the bidi marks reorder what is printed. */
const UNPRINTABLE = /[\p{Cc}\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

/** Names, notes and paths come from other processes and files, so none reaches the terminal as is. */
export const clean = (text: string): string => text.replace(/[\t\r\n]+/g, " ").replace(UNPRINTABLE, "");

/** JSON that keeps every value exact but spells unprintable characters as escapes. */
export const cleanJson = (value: unknown): string =>
  JSON.stringify(value).replace(UNPRINTABLE, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** `4s`, `12m`, `3h05m`, `2d`. */
export function formatAge(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return `${Math.floor(Math.max(0, ms) / 1000)}s`;
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours}h${String(minutes % 60).padStart(2, "0")}m` : `${Math.floor(hours / 24)}d`;
}

const MAX_CELL = 48;

function cell(text: string): string {
  const chars = [...clean(text)];
  return chars.length > MAX_CELL ? `${chars.slice(0, MAX_CELL - 1).join("")}…` : chars.join("") || "-";
}

/** Left-aligned columns. The last one is never cut, so an id or a path there stays whole. */
export function table(head: readonly string[], rows: readonly (readonly string[])[]): string {
  const cells = [head, ...rows].map((row) => row.map((text, at) => (at === head.length - 1 ? clean(text) || "-" : cell(text))));
  const widths = head.map((_, at) => Math.max(...cells.map((row) => [...(row[at] ?? "")].length)));
  const pad = (text: string, at: number): string => text + " ".repeat((widths[at] ?? 0) - [...text].length);
  return cells.map((row) => `${row.map(pad).join("  ").trimEnd()}\n`).join("");
}
