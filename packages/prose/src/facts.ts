// A port of the writer experiment's fact guard (TP-7289). Where it departs from the original it is stricter: it lists
// more, because a fact the code fails to list may never be looked at again.

export type FactKind = "number" | "id" | "name" | "path" | "code" | "flag" | "negation";

export interface Fact {
  kind: FactKind;
  /** The words as written; for a negation, its whole sentence. */
  raw: string;
  /** The form two texts are compared in, so "1,200" meets "1200" and "two" meets "2". */
  norm: string;
  /** The sentence or list line the fact sits in. */
  sentence: string;
}

const URL = /https?:\/\/[^\s)>\]]*[^\s)>\].,;:!?'"]/g;
const PATH =
  /(?<![\w/])(?:~|\.{1,2})?\/?(?:[\w.@+-]+\/)+[\w.@+-]*[\w@+-]|(?<![\w/.-])[\w.-]*\w\.(?:md|json|jsonl|py|ts|tsx|js|cjs|mjs|sh|yaml|yml|toml|txt|log|html|css|lock|env|sql|csv|png|jpg|jpeg|svg|blend|pdf|plist|db|zip|gz|wav|mp4|usd|glb|obj|ply)\b/g;
const CODE = /`([^`\n]{1,120})`/g;
const FLAG = /(?<![\w-])(?:--[A-Za-z][\w-]*|-[A-Za-z]{1,3}\b(?!-))/g;
/** "ticket 45" and "pull request 45" name a thing, where "45 tickets" counts them. */
const REFERENCE = /(?<=\b(?:ticket|issue|task|bug|change|pr|pull request)\s)\d+\b(?![.,:]\d|\s?%)/gi;
const ID_PATTERNS = [
  // A lower-case one must start the word, or "barn-owl-2" would read as the id "owl-2".
  /\b(?:[A-Z][A-Za-z]{0,9}|(?<!-)[a-z][A-Za-z]{0,9})-\d+[a-z]?\b/g,
  /\b[A-Za-z]{0,10}#\d+\b|#\d+\b/g,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g,
  /\b(?=[a-f0-9]*\d)(?=[a-f0-9]*[a-f])[a-f0-9]{7,40}\b/g,
  /(?<![\w-])[A-Za-z]{1,3}\d+(?:\.\d+)*(?![\w-])/g,
];
const SIGN_WORD = String.raw`\b(?:[Mm]inus|[Nn]egative)\s+`;
// A hyphen is a minus only where a word could start, so "3-5" stays a range and "step-3" a name.
const SIGN = String.raw`((?<=^|[\s("'“‘*=<>~≈,:/$€£[])[-−–][$€£]?|${SIGN_WORD})?`;
const DIGITS = String.raw`((?<![\w#])(?<![A-Za-z]-)(?:\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:[.:]\d+)*|(?<![\w.])\.\d+)`;
const PERCENT = String.raw`\s?%|\s+percent\b`;
const UNIT = String.raw`(${PERCENT}|\s?(?:ms|[kKMGT]B|kg|km|cm|mm|lb)\b|[A-Za-z]{1,3}\b)?`;
const NUMBER = new RegExp(SIGN + DIGITS + UNIT, "g");
const NUMBER_WORD = new RegExp(String.raw`(${SIGN_WORD})?\b([A-Za-z]+)\b(${PERCENT})?`, "g");
const CAMEL_OR_SNAKE = /\b[A-Za-z]+[a-z][A-Z][A-Za-z0-9]*\b|\b[a-z]+(?:_[a-z0-9]+)+\b/g;
const KEBAB = /(?<![\w/.-])[a-z][a-z0-9]*(?:-[a-z0-9]+){1,5}(?![\w/-])/g;
const CAPITALISED = /(?<![\p{L}\p{N}_])\p{Lu}[\p{L}\p{N}]*\p{Ll}[\p{L}\p{N}]*(?![\p{L}\p{N}_])/gu;
const ACRONYM = /\b[A-Z]{2,8}\d*\b/g;
const LOWERCASE_WORD = /(?<![\p{L}\p{N}_])\p{Ll}[\p{L}\p{N}]*/gu;
const NEGATION = /\b(?:not|no|never|none|nothing|nobody|nowhere|neither|nor|cannot|without|unable)\b|n['’]t\b/gi;
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’_#-]*/u;
const LIST_MARK = /^\s*(?:[-*•]|\d+[.)])\s+/;
const SENTENCE_BREAK = /(?<=[.!?])["”’')\]]*\s+(?=[A-Z`#[(])/;

/** Number words that are facts when they are written. */
const SPELLED: Readonly<Record<string, string>> = {
  zero: "0", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", eleven: "11",
  twelve: "12", thirteen: "13", fourteen: "14", fifteen: "15", sixteen: "16", seventeen: "17", eighteen: "18", nineteen: "19",
  twenty: "20", thirty: "30", forty: "40", fifty: "50", sixty: "60", seventy: "70", eighty: "80", ninety: "90",
  hundred: "100", thousand: "1000",
};
/** Words too ordinary to be a number fact, which can still stand in for one a rewrite spelled another way. */
const LOOSELY_SPELLED: Readonly<Record<string, string>> = {
  one: "1", once: "1", single: "1", a: "1", an: "1", first: "1", twice: "2", both: "2", second: "2", pair: "2", couple: "2",
  third: "3", fourth: "4", fifth: "5", dozen: "12", half: "0.5", no: "0", none: "0", nothing: "0", neither: "0",
};
export const STOP_WORDS: ReadonlySet<string> = new Set(
  ("a an the and or but so then if when while of to in on at by for from with without into onto over under as is are was " +
    "were be been being it its this that these those there here i you we they he she my your our their his her me us them " +
    "do does did done has have had not no yes can could will would should may might must also just only still now than too " +
    "very more most less some any each every all both either which who whom whose what where why how about after before " +
    "because since until up down out off again once new old own same other such one two").split(" "),
);
/** Words that open a sentence with a capital without being a name. */
const SENTENCE_OPENERS: ReadonlySet<string> = new Set(
  "today tomorrow yesterday three four five please note next last first second third nothing everything anything something".split(" "),
);
const ORDINARY_KEBAB_PARTS: ReadonlySet<string> = new Set(
  ("end to of in on up off out by re non pre post self well long short high low full real time based level side wide free " +
    "first second third last one two three four five six ten day week month year old new hand made read only write up down " +
    "over under cross multi single double half").split(" "),
);
const NOT_ACRONYMS: ReadonlySet<string> = new Set(["OK", "AM", "PM"]);

/** Sentences and list lines, in order. */
export function sentencesOf(text: string): string[] {
  return text
    .split(/\r?\n/)
    .flatMap((line) => line.replace(LIST_MARK, "").trim().split(SENTENCE_BREAK))
    .filter((part) => WORD.test(part))
    .map((part) => part.trim());
}

type Found = Pick<Fact, "kind" | "raw" | "norm">;

interface Scan {
  found: Found[];
  /** The text with everything found blanked, at unchanged offsets, so nothing is read twice under two kinds. */
  rest: string;
}

function take(scan: Scan, kind: FactKind, pattern: RegExp, norm: (raw: string) => string = (raw) => raw): void {
  scan.rest = scan.rest.replace(pattern, (whole: string, group: unknown) => {
    const raw = (kind === "code" && typeof group === "string" ? group : whole).trim();
    scan.found.push({ kind, raw, norm: norm(raw) });
    return " ".repeat(whole.length);
  });
}

const lower = (raw: string): string => raw.toLowerCase();

/** What is written to be read as one token: addresses, code, paths, flags and ids. */
function scanLiterals(text: string): Scan {
  const scan: Scan = { found: [], rest: text };
  take(scan, "path", URL);
  take(scan, "code", CODE);
  take(scan, "path", PATH);
  take(scan, "flag", FLAG);
  for (const pattern of ID_PATTERNS) take(scan, "id", pattern, lower);
  take(scan, "id", REFERENCE, (raw) => `#${raw}`);
  return scan;
}

/** The sign and the unit are part of the value: "-5%" is neither "5%" nor "-5". */
function numberNorm(sign: string, digits: string, unit: string): string {
  const value = digits.replaceAll(",", "").replace(/^\./, "0.");
  return (sign ? "-" : "") + value + unit.trim().replace("percent", "%");
}

function digitNorm(raw: string): string {
  const [, sign = "", digits = "", unit = ""] = new RegExp(`^${SIGN}${DIGITS}${UNIT}$`).exec(raw) ?? [];
  return numberNorm(sign, digits, unit);
}

function takeNumbers(scan: Scan, words: Readonly<Record<string, string>>): void {
  take(scan, "number", NUMBER, digitNorm);
  for (const [raw, sign = "", word = "", unit = ""] of scan.rest.matchAll(NUMBER_WORD)) {
    const key = word.toLowerCase();
    if (Object.hasOwn(words, key)) scan.found.push({ kind: "number", raw, norm: numberNorm(sign, words[key] ?? "", unit) });
  }
}

/**
 * Every value a text states by itself, repeats included: the digits of an id, a path or a code span are not numbers.
 * "Both", "a" and "no" are read as numbers too, so a rewrite may use them for a value the original gave in digits.
 */
export function numbersIn(text: string): string[] {
  const scan: Scan = { found: [], rest: scanLiterals(text).rest };
  takeNumbers(scan, { ...SPELLED, ...LOOSELY_SPELLED });
  return scan.found.map(({ norm }) => norm);
}

const negationsOf = (rest: string): number => rest.match(NEGATION)?.length ?? 0;

/** Negations in the prose itself, so the "no" of "--no-log" does not stand in for a lost "not". */
export const countNegations = (text: string): number => negationsOf(scanLiterals(text).rest);

function isKebabName(word: string): boolean {
  const parts = word.split("-");
  return parts.length >= 3 || parts.some((part) => /^\d+$/.test(part) || (part.length <= 3 && !ORDINARY_KEBAB_PARTS.has(part)));
}

/** A capital inside a sentence marks a name. One that opens a sentence does too, unless the text also writes it in lower case. */
function isCapitalName(word: string, before: string, lowercase: ReadonlySet<string>): boolean {
  const key = word.toLowerCase();
  if (STOP_WORDS.has(key) || SENTENCE_OPENERS.has(key) || Object.hasOwn(SPELLED, key)) return false;
  const opens = !WORD.test(before) || /[:.!?]\s*$/.test(before);
  return !opens || !lowercase.has(key);
}

function namesIn(rest: string, lowercase: ReadonlySet<string>): string[] {
  const kebab = (rest.match(KEBAB) ?? []).filter(isKebabName);
  const capitals = [...rest.matchAll(CAPITALISED)]
    .filter((match) => isCapitalName(match[0], rest.slice(0, match.index), lowercase))
    .map((match) => match[0]);
  const acronyms = (rest.match(ACRONYM) ?? []).filter((word) => !NOT_ACRONYMS.has(word));
  return [...kebab, ...capitals, ...acronyms];
}

function scanSentence(sentence: string): Scan & { sentence: string } {
  const scan = scanLiterals(sentence);
  takeNumbers(scan, SPELLED);
  take(scan, "name", CAMEL_OR_SNAKE);
  return { ...scan, sentence };
}

/** Every mention of a fact, in sentence order, repeats included. A sentence with negations has one negation fact. */
export function factMentions(text: string): Fact[] {
  const scans = sentencesOf(text).map(scanSentence);
  const lowercase = new Set(scans.flatMap(({ rest }) => rest.match(LOWERCASE_WORD) ?? []));
  return scans.flatMap(({ sentence, found, rest }) => {
    const names = namesIn(rest, lowercase).map((raw): Found => ({ kind: "name", raw, norm: lower(raw) }));
    const negated: Found[] = negationsOf(rest) > 0 ? [{ kind: "negation", raw: sentence, norm: sentence }] : [];
    return [...found, ...names, ...negated].map((fact): Fact => ({ ...fact, sentence }));
  });
}

/** Every fact in a text, in sentence order. A fact repeated in one sentence is listed once; in two sentences, twice. */
export function extractFacts(text: string): Fact[] {
  return [...new Map(factMentions(text).map((fact) => [JSON.stringify([fact.kind, fact.norm, fact.sentence]), fact])).values()];
}
