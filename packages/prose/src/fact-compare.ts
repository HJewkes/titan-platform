import { STOP_WORDS, countNegations, extractFacts, factMentions, numbersIn, sentencesOf, type Fact } from "./facts.js";

/** Share of a sentence's content words the rewrite must hold in one place for the sentence to count as kept. */
const KEPT_SHARE = 0.34;
const CONTENT_WORD = /[A-Za-z0-9][A-Za-z0-9'’_#-]*/g;
const SUFFIXES = ["ing", "ed", "es", "s"];

export interface FactComparison {
  /** Facts of the original the code could not find in the rewrite. A candidate loss, not a proven one. */
  missing: Fact[];
  /** Facts of the rewrite the original does not hold. */
  added: { fact: Fact; inContext: boolean }[];
}

function stem(word: string): string {
  const suffix = SUFFIXES.find((ending) => word.endsWith(ending) && word.length - ending.length >= 4);
  return suffix === undefined ? word : word.slice(0, -suffix.length);
}

/** Bare numbers are left out: a changed one would pull its sentence towards a neighbour that still holds the old value. */
function contentWords(text: string): Set<string> {
  const words = (text.replaceAll("`", " ").match(CONTENT_WORD) ?? []).map((raw) => raw.toLowerCase().replace(/['’\-_#]+$/, ""));
  return new Set(words.filter((word) => word.length >= 2 && !/^\d+$/.test(word) && !STOP_WORDS.has(word)).map(stem));
}

interface Passage {
  text: string;
  words: Set<string>;
}

/** Each sentence of the rewrite, then each neighbouring pair, since a rewrite often splits one sentence in two. */
function passagesOf(rewrite: string): Passage[] {
  const sentences = sentencesOf(rewrite);
  const pairs = sentences.slice(1).map((sentence, index) => `${sentences[index]} ${sentence}`);
  return [...sentences, ...pairs].map((text) => ({ text, words: contentWords(text) }));
}

/** The passage of the rewrite that says what `sentence` said, or undefined when the rewrite seems to have left it out. */
function keptAs(sentence: string, passages: readonly Passage[]): string | undefined {
  if (passages.some((passage) => passage.text === sentence)) return sentence;
  const words = [...contentWords(sentence)];
  let best: { share: number; text: string } | undefined;
  for (const passage of passages) {
    const share = words.filter((word) => passage.words.has(word)).length / Math.max(1, words.length);
    if (share >= KEPT_SHARE && share > (best?.share ?? 0)) best = { share, text: passage.text };
  }
  return best?.text;
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Finds `part` as a whole word, so "CI" is not found in "decision". A plural or possessive still counts. */
function holds(text: string, part: string): boolean {
  if (part === "") return false;
  const start = /^[\p{L}\p{N}_]/u.test(part) ? "(?<![\\p{L}\\p{N}_])" : "";
  const end = /[\p{L}\p{N}_]$/u.test(part) ? "(?:['’]?s)?(?![\\p{L}\\p{N}_])" : "";
  return new RegExp(start + escaped(part) + end, "u").test(text);
}

/** Finds a literal exactly as written, and not as part of a longer one: "--fast" is not found in "--fast-start". */
const holdsToken = (text: string, token: string): boolean => new RegExp(`(?<![\\w-])${escaped(token)}(?![\\w-])`).test(text);

const NUMBERED_ID = /^([a-z]*)[-#](\d+[a-z]?)$/;
const HASH_OR_UUID = /^(?:[0-9a-f]{7,40}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

/** "ab-45" and "#45" are one id, "ab-45" and "cd-45" are two. A hash may be cut short, as people do. */
function sameId(a: string, b: string): boolean {
  if (a === b) return true;
  const [, prefixA, numberA] = NUMBERED_ID.exec(a) ?? [];
  const [, prefixB, numberB] = NUMBERED_ID.exec(b) ?? [];
  if (numberA !== undefined) return numberA === numberB && (prefixA === "" || prefixB === "");
  return HASH_OR_UUID.test(a) && HASH_OR_UUID.test(b) && (a.startsWith(b) || b.startsWith(a));
}

/** A path may lose leading folders, down to its file name, but may not move to another folder. */
function holdsPath(text: string, norm: string): boolean {
  if (holds(text, norm)) return true;
  const parts = norm.replace(/\/+$/, "").split("/");
  const tails = parts.map((_, index) => parts.slice(index).join("/")).filter((tail) => tail.length >= 6);
  return tails.some((tail) => new RegExp(`(?<![\\w/@~-]|[\\w/]\\.)${escaped(tail)}(?![\\w/-])`).test(text));
}

/** Case, hyphens, underscores and the joins of a camel-case name may all change. */
function holdsName(text: string, fact: Fact): boolean {
  const low = text.toLowerCase();
  const flat = low.replace(/[-_`]+/g, " ");
  const spaced = fact.raw.replace(/(?<=[a-z])(?=[A-Z])/g, " ").toLowerCase();
  const plain = fact.norm.toLowerCase().replace(/[-_]+/g, " ").trim();
  return holds(low, fact.norm.toLowerCase()) || holds(flat, plain) || holds(flat, spaced);
}

type Finder = (fact: Fact) => boolean;

/**
 * Whether a text holds a fact in any form a reader would know it by. Negations are compared by sentence, so here they
 * always count as held.
 */
function finderFor(text: string): Finder {
  const numbers = new Set(numbersIn(text));
  const ids = factMentions(text).filter((fact) => fact.kind === "id").map((fact) => fact.norm);
  return (fact) => {
    switch (fact.kind) {
      case "number": return numbers.has(fact.norm);
      case "id": return ids.some((id) => sameId(id, fact.norm)) || holdsToken(text.toLowerCase(), fact.norm);
      case "path": return holdsPath(text, fact.norm);
      case "flag":
      case "code": return holdsToken(text, fact.norm);
      case "name": return holdsName(text, fact);
      case "negation": return true;
    }
  };
}

const timesStated = (text: string, norm: string): number => numbersIn(text).filter((value) => value === norm).length;

/**
 * Lists what a rewrite may have lost and what it added. A number or a negation must also survive, as often as it was
 * stated, in the passage that keeps its sentence: the same number elsewhere, or a second "not" beside it, does not stand
 * in for it. That passage is a guess from shared words, so a number repeated across alike sentences can still slip by.
 */
export function compareFacts(original: string, rewrite: string, context = ""): FactComparison {
  const passages = passagesOf(rewrite);
  const keptPassages = new Map(sentencesOf(original).map((sentence) => [sentence, keptAs(sentence, passages)]));
  const inRewrite = finderFor(rewrite);
  const isMissing = (fact: Fact): boolean => {
    const kept = keptPassages.get(fact.sentence);
    if (fact.kind === "negation") return kept === undefined || countNegations(kept) < countNegations(fact.sentence);
    if (!inRewrite(fact)) return true;
    return fact.kind === "number" && kept !== undefined && timesStated(kept, fact.norm) < timesStated(fact.sentence, fact.norm);
  };
  const inOriginal = finderFor(original);
  const inContext = finderFor(context);
  return {
    missing: extractFacts(original).filter(isMissing),
    added: extractFacts(rewrite).filter((fact) => !inOriginal(fact)).map((fact) => ({ fact, inContext: inContext(fact) })),
  };
}

type Same = (a: Fact, b: Fact) => boolean;

const identical: Same = (a, b) => a.kind === b.kind && a.norm === b.norm;
/** The only changes of form `strictSentence` allows beyond `norm`: an id's prefix or hash cut short, and backticks. */
const equivalent: Same = (a, b) =>
  a.kind === b.kind ? a.kind === "id" && sameId(a.norm, b.norm) : (a.kind === "code" || b.kind === "code") && a.raw === b.raw;

/** Pairs facts off one for one, exact matches first, and returns what is left on each side. */
function unpaired(before: readonly Fact[], after: readonly Fact[]): { lost: Fact[]; added: Fact[] } {
  let lost = [...before];
  const added = [...after];
  for (const same of [identical, equivalent]) {
    lost = lost.filter((fact) => {
      const at = added.findIndex((other) => same(fact, other));
      if (at !== -1) added.splice(at, 1);
      return at === -1;
    });
  }
  return { lost, added };
}

/**
 * Code only, for an edit to one sentence: every reason `after` may not replace `before`. Empty means each fact
 * `extractFacts` lists is there as often as before, in the same form or one `equivalent` names, and the count of
 * negations is unchanged. It cannot see two facts that traded places, or anything `extractFacts` does not list.
 */
export function strictSentence(before: string, after: string): string[] {
  const factsOf = (text: string): Fact[] => factMentions(text).filter((fact) => fact.kind !== "negation");
  const { lost, added } = unpaired(factsOf(before), factsOf(after));
  const negationsMoved = countNegations(before) !== countNegations(after);
  return [
    ...lost.map((fact) => `${fact.kind} lost: ${fact.raw}`),
    ...added.map((fact) => `${fact.kind} added: ${fact.raw}`),
    ...(negationsMoved ? ["negation count changed"] : []),
  ];
}
