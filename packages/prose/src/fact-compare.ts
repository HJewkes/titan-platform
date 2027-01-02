import { STOP_WORDS, countNegations, extractFacts, numbersIn, sentencesOf, type Fact } from "./facts.js";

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

/** "TP-45" may become "45" or "#45", never "VW-45". A bare "#45" may gain any prefix. */
function holdsId(text: string, norm: string): boolean {
  const low = text.toLowerCase();
  const numbered = /^([a-z]*)[-#](\d+[a-z]?)$/.exec(norm);
  if (!numbered) return new RegExp(`(?<![a-z0-9])${escaped(norm)}`).test(low);
  const [, prefix, number] = numbered;
  const bare = prefix ? `(?<![\\w.#-])#?${number}` : `(?<![\\w.])${number}`;
  return new RegExp(`(?<![\\w])${escaped(norm)}(?!\\w)|${bare}(?!\\w)`).test(low);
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

/** Whether a text holds a fact in any form. Negations are compared by sentence, so here they always count as held. */
function finderFor(text: string, looseNumbers: boolean): Finder {
  const numbers = new Set(numbersIn(text, looseNumbers));
  return (fact) => {
    switch (fact.kind) {
      case "number": return numbers.has(fact.norm);
      case "id": return holdsId(text, fact.norm);
      case "path": return holdsPath(text, fact.norm);
      case "flag": return new RegExp(`(?<![\\w-])${escaped(fact.norm)}(?![\\w-])`).test(text);
      case "code":
      case "name": return holdsName(text, fact);
      case "negation": return true;
    }
  };
}

const timesStated = (text: string, norm: string, loose: boolean): number =>
  numbersIn(text, loose).filter((value) => value === norm).length;

/**
 * Lists what a rewrite may have lost and what it added. A number or a negation must also survive, as often as it was
 * stated, in the passage that keeps its sentence: the same number elsewhere, or a second "not" beside it, does not stand
 * in for it. That passage is a guess from shared words, so a number repeated across alike sentences can still slip by.
 */
export function compareFacts(original: string, rewrite: string, context = ""): FactComparison {
  const passages = passagesOf(rewrite);
  const keptPassages = new Map(sentencesOf(original).map((sentence) => [sentence, keptAs(sentence, passages)]));
  const inRewrite = finderFor(rewrite, true);
  const isMissing = (fact: Fact): boolean => {
    const kept = keptPassages.get(fact.sentence);
    if (fact.kind === "negation") return kept === undefined || countNegations(kept) < countNegations(fact.sentence);
    if (!inRewrite(fact)) return true;
    return fact.kind === "number" && kept !== undefined && timesStated(kept, fact.norm, true) < timesStated(fact.sentence, fact.norm, true);
  };
  const facts = extractFacts(original);
  const inContext = finderFor(context, true);
  return {
    missing: facts.filter(isMissing),
    added: addedFacts(original, facts, rewrite).map((fact) => ({ fact, inContext: inContext(fact) })),
  };
}

/**
 * A number the original holds only inside an id, path or code span is added once the rewrite states it more often: the
 * 45 of "AB-45" does not support "failed 45 times". One the original states by itself may be repeated, since an
 * explanation often does.
 */
function addedFacts(original: string, originalFacts: readonly Fact[], rewrite: string): Fact[] {
  const inOriginal = finderFor(original, true);
  const stated = new Set(originalFacts.filter((fact) => fact.kind === "number").map((fact) => fact.norm));
  return extractFacts(rewrite).filter((fact) => {
    if (!inOriginal(fact)) return true;
    if (fact.kind !== "number" || stated.has(fact.norm)) return false;
    const times = timesStated(original, fact.norm, false);
    return times > 0 && timesStated(rewrite, fact.norm, false) > times;
  });
}

/** Facts of `from` that `to` does not hold, or for a number, states less often: "40 of 40" is not kept by one "40". */
function strictlyAbsent(from: string, to: string): Fact[] {
  const inTo = finderFor(to, false);
  return extractFacts(from).filter((fact) =>
    fact.kind === "number" ? timesStated(to, fact.norm, false) < timesStated(from, fact.norm, false) : !inTo(fact));
}

/**
 * Code only, for an edit to one sentence: every reason `after` may not replace `before`. Empty means the code found no
 * lost or added fact, each number stated as often as before, and the same count of negations. It cannot see two facts
 * that traded places, or anything `extractFacts` does not list.
 */
export function strictSentence(before: string, after: string): string[] {
  const lost = strictlyAbsent(before, after);
  const added = strictlyAbsent(after, before);
  const negationsMoved = countNegations(before) !== countNegations(after);
  return [
    ...lost.map((fact) => `${fact.kind} lost: ${fact.raw}`),
    ...added.map((fact) => `${fact.kind} added: ${fact.raw}`),
    ...(negationsMoved ? ["negation count changed"] : []),
  ];
}
