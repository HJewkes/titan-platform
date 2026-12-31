import { contentHashOf } from "@titan-design/store-sqlite";

const TOKEN = /[a-z0-9_]+/g;
const NEGATION = /\b(never|don['’]?t|do not|avoid|not|no|stop|without)\b/i;
const PROHIBITION = /\b(never|don['’]?t|do not|avoid|not|no|stop)\b/gi;
const QUALIFIERS = ["with", "without", "unless", "before", "after"];
const UNLESS_CLAUSE = /\bunless\b.*?(?=[,;.](?:\s|$)|$)/gis;
const QUALIFIER_WORD = new RegExp(`\\b(${QUALIFIERS.join("|")})\\b`, "gi");

/** Lowercase alphanumeric tokens of two or more characters, as a set. */
export function tokenize(text: string): Set<string> {
  const out = new Set<string>();
  for (const match of text.toLowerCase().matchAll(TOKEN)) if (match[0].length >= 2) out.add(match[0]);
  return out;
}

/** Case- and whitespace-insensitive form used for exact-duplicate detection. */
export function normalizeContent(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

export function contentKey(text: string): string {
  return contentHashOf(normalizeContent(text));
}

export function jaccard(a: string, b: string): number {
  const ta = tokenize(a);
  const tb = tokenize(b);
  if (ta.size === 0 && tb.size === 0) return 1;
  let shared = 0;
  for (const token of ta) if (tb.has(token)) shared++;
  return shared / (ta.size + tb.size - shared);
}

/** Whether a rule is phrased as a prohibition; used only to flag likely conflicts, never to block. */
export function isNegated(text: string): boolean {
  return NEGATION.test(text);
}

/**
 * What two similar rules must share to mean the same thing: how many prohibitions they hold, whichever words
 * those use, and which qualifiers. "Never X" and "avoid X" agree; "never X before Y" and "never X after Y" do not.
 */
export function ruleSense(text: string): string {
  return [prohibitionCount(text), ...qualifiers(text)].join(" ");
}

function prohibitionCount(text: string): number {
  return [...text.matchAll(PROHIBITION)].length;
}

function qualifiers(text: string): string[] {
  const tokens = tokenize(text);
  return QUALIFIERS.filter((word) => tokens.has(word));
}

/** What a rule says once its qualifiers, and any `unless` clause, are set aside. */
function unqualified(text: string): string {
  return text.replace(UNLESS_CLAUSE, " ").replace(QUALIFIER_WORD, " ");
}

/** Whether two rules hold the same prohibitions and wording, and part only on their qualifiers. */
export function differsByQualifier(a: string, b: string, threshold: number): boolean {
  if (prohibitionCount(a) !== prohibitionCount(b)) return false;
  return qualifiers(a).join(" ") !== qualifiers(b).join(" ") && jaccard(unqualified(a), unqualified(b)) >= threshold;
}
