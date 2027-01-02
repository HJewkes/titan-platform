/** U+FF20, the full-width at sign: one UTF-16 unit like `@`, so offsets into the prompt still hold. */
const FULL_WIDTH_AT = "\uFF20";

/** Wider than the forms seen to expand (`@/abs`, `@rel.txt`, `@"/a b"`), because the CLI's own rule can change. */
const MENTION = /(?<![A-Za-z0-9_])@(?=\S)/g;

/** `claude -p` replaces an `@path` in the prompt with that file's contents, even with every tool off. */
export function escapeMentions(text: string): string {
  return text.replace(MENTION, FULL_WIDTH_AT);
}

/** Undoes the escape in a reply, unless the prompt had no mention or already held U+FF20, when the reply's own is kept. */
export function restoreMentions(reply: unknown, prompt: string): unknown {
  const ambiguous = prompt.includes(FULL_WIDTH_AT);
  return ambiguous || escapeMentions(prompt) === prompt ? reply : restoreStrings(reply);
}

function restoreStrings(value: unknown): unknown {
  if (typeof value === "string") return value.replaceAll(FULL_WIDTH_AT, "@");
  if (Array.isArray(value)) return value.map(restoreStrings);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [restoreStrings(key), restoreStrings(item)]));
}
