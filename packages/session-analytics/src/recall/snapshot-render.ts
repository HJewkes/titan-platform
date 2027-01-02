import { formatCitation } from "./citation.js";
import type { SnapshotItem, SnapshotSections, StateSnapshot } from "./snapshot-types.js";

/** Claude Code cuts hook context at 10,000 characters. */
const DEFAULT_MAX_CHARS = 9000;
const TEXT_CHARS = 200;

type SectionView = { [K in keyof SnapshotSections]: { title: string; line: (item: SnapshotSections[K][number]) => string } };

const SECTIONS: SectionView = {
  agents: { title: "Agents I spawned", line: (a) => `${a.name} ${a.state}${a.report ? `: ${clip(a.report.firstLine)} [${formatCitation(a.report.citation)}]` : ", no report"}` },
  pullRequests: {
    title: "Pull requests",
    line: (p) => `${p.pr} ${p.state}${p.stateRecorded ? "" : " (no state recorded)"}, ${p.head ? `head ${p.head.slice(0, 9)}` : "head unknown"}${p.opened ? ", mine" : ""}`,
  },
  owed: { title: "Messages I have not answered", line: (m) => `${m.from} ${m.msgId ?? ""}: ${clip(m.text)}` },
  openQuestions: { title: "Open questions to the owner", line: (q) => `${q.msgId}: ${clip(q.text)}` },
  answeredQuestions: { title: "Answered questions", line: (q) => `${q.msgId}: ${clip(q.text)} -> ${q.answer.by}: ${clip(q.answer.text)} [${formatCitation(q.answer.citation)}]` },
  decisions: { title: "Decisions", line: (d) => `${d.basis} (${d.by}): ${clip(d.text)}${d.question === null ? "" : ` (on: ${clip(d.question)})`}` },
  ownerMessages: { title: "What the owner told me", line: (m) => clip(m.text) },
  claims: { title: "Open claims", line: (c) => `${clip(c.patterns.join(", ") || "whole worktree")} in ${c.worktreePath ?? "my worktree"}` },
  tasks: { title: "Tasks I touched", line: (t) => t.id },
  branches: { title: "Branches I touched", line: (b) => b.id },
  inboxCursor: { title: "Inbox cursor", line: (c) => `read up to ${c.msgId}; ${c.later} arrived later` },
};

const isSection = (key: string): key is keyof SnapshotSections => key in SECTIONS;

interface Block {
  header: string;
  lines: string[];
  /** How many of `lines`, from the oldest, are left out. */
  dropped: number;
  /** Length of the kept lines with their newlines. */
  chars: number;
}

/**
 * The snapshot as text of at most `maxChars` characters, each line ending in its citation. Over the limit, the longest
 * section gives up its oldest item first, so a long section cannot push out a short one. Throws when `maxChars` cannot
 * hold the section headers.
 */
export function renderSnapshot(snapshot: StateSnapshot, { maxChars = DEFAULT_MAX_CHARS }: { maxChars?: number } = {}): string {
  const title = `# State of ${clip(snapshot.agentName)} at ${snapshot.cutAt}`;
  const blocks = Object.keys(SECTIONS).filter(isSection).map((key) => blockOf(snapshot.sections, key));
  let total = title.length + blocks.reduce((sum, block) => sum + lengthOf(block), 0);
  while (total > maxChars) {
    const longest = blocks.filter((b) => b.dropped < b.lines.length).sort((a, b) => b.chars - a.chars)[0];
    if (!longest) throw new RangeError(`maxChars ${maxChars} cannot hold the section headers`);
    total -= lengthOf(longest);
    longest.chars -= longest.lines[longest.dropped]!.length + 1;
    longest.dropped += 1;
    total += lengthOf(longest);
  }
  return title + blocks.map(textOf).join("");
}

function blockOf<K extends keyof SnapshotSections>(sections: SnapshotSections, key: K): Block {
  const { title, line } = SECTIONS[key];
  const items: readonly (SnapshotItem & SnapshotSections[K][number])[] = sections[key];
  const lines = items.map((item) => `- ${line(item)} [${formatCitation(item.citation)}]`);
  return { header: `\n\n## ${title} (${items.length})`, lines, dropped: 0, chars: lines.reduce((sum, l) => sum + l.length + 1, 0) };
}

const droppedNote = ({ dropped }: Block): string => (dropped ? `\n- ${dropped} older not shown` : "");
const lengthOf = (block: Block): number => block.header.length + droppedNote(block).length + block.chars;
const textOf = (block: Block): string => [block.header + droppedNote(block), ...block.lines.slice(block.dropped)].join("\n");

/** One line, so text from a message cannot pass for a header or an item of its own. */
function clip(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= TEXT_CHARS ? line : `${line.slice(0, TEXT_CHARS - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
}
