// The panel page bundles this module for the browser, so it imports types only.
import type { SessionMarks } from "@titan-design/session-layout";
import type { BackgroundWork } from "@titan-design/session-read/live";

interface Grouped {
  marks: SessionMarks;
  repo: string | null;
}

interface Filterable extends Grouped {
  name: string | null;
  cwd: string | null;
  state: string;
}

interface Placed {
  marks: SessionMarks;
  name: string | null;
  pid: number;
}

export const groupLabel = ({ marks, repo }: Grouped): string | null => marks.group ?? repo;

const count = (n: number, noun: string): string[] => (n === 0 ? [] : [`${n} ${noun}${n === 1 ? "" : "s"}`]);

/** `2 agents, 1 shell`; empty when nothing runs. */
export const backgroundBadge = ({ agents, shells, loops }: BackgroundWork): string =>
  [...count(agents, "agent"), ...count(shells, "shell"), ...count(loops, "loop")].join(", ");

export const byText = (a: string | null, b: string | null): number =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : a.localeCompare(b);

/** Infinity minus itself is NaN, so two rows without an order compare as equal first. */
const byOrder = (a: number | null, b: number | null): number => (a === b ? 0 : (a ?? Infinity) - (b ?? Infinity));

/** The user's own order inside one group, then starred sessions, then by name. */
export const inManualOrder = (a: Placed, b: Placed): number =>
  byOrder(a.marks.order, b.marks.order) ||
  Number(b.marks.starred) - Number(a.marks.starred) ||
  byText(a.name, b.name) ||
  a.pid - b.pid;

/** Every word must match. `#tag` matches one whole tag; any other word is looked for in the row's text. */
export function matchesFilter(row: Filterable, filter: string): boolean {
  const { note, tags } = row.marks;
  const text = [row.name, groupLabel(row), row.cwd, row.state, note, ...tags].join("\n").toLowerCase();
  const exactTags = new Set(tags.map((tag) => `#${tag.toLowerCase()}`));
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  return words.every((word) => (word.startsWith("#") ? exactTags.has(word) : text.includes(word)));
}
