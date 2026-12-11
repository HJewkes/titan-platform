import { normalize } from "./diff.js";

export type WordEdit =
  | { op: "match" | "substitution"; ref: string; hyp: string }
  | { op: "deletion"; ref: string }
  | { op: "insertion"; hyp: string };

export interface WordErrorRate {
  /** `(substitutions + deletions + insertions) / refWords`; see `wordErrorRate` for an empty reference. */
  wer: number;
  substitutions: number;
  deletions: number;
  insertions: number;
  refWords: number;
  /** One minimum-edit path over the normalised words, in order. */
  alignment: WordEdit[];
}

export interface Term {
  term: string;
  /** The ways a recogniser may write the term; include the term itself if that counts. */
  aliases: string[];
}

export interface TermRecall {
  /** Terms heard over terms asked for; 1 when no terms are asked for. */
  recall: number;
  terms: { term: string; heard: boolean }[];
}

/**
 * Word-level Levenshtein distance over the `normalize`d texts, each edit costing 1.
 *
 * An empty reference has no words to divide by: `wer` is 0 when the hypothesis is also
 * empty, and otherwise `Infinity`, with `insertions` holding the hypothesis word count.
 */
export function wordErrorRate(ref: string, hyp: string): WordErrorRate {
  const refWords = normalizedWords(ref);
  const alignment = align(refWords, normalizedWords(hyp));
  const count = (op: WordEdit["op"]) => alignment.filter((edit) => edit.op === op).length;
  const substitutions = count("substitution");
  const deletions = count("deletion");
  const insertions = count("insertion");
  const errors = substitutions + deletions + insertions;
  const wer = errors === 0 ? 0 : errors / refWords.length;
  return { wer, substitutions, deletions, insertions, refWords: refWords.length, alignment };
}

/** A term is heard when any alias appears as a contiguous run of whole words in `hyp`. */
export function termRecall(terms: Term[], hyp: string): TermRecall {
  const heardWords = normalizedWords(hyp);
  const hits = terms.map(({ term, aliases }) => ({
    term,
    heard: aliases.some((alias) => containsRun(heardWords, normalizedWords(alias))),
  }));
  const heard = hits.filter((hit) => hit.heard).length;
  return { recall: terms.length === 0 ? 1 : heard / terms.length, terms: hits };
}

function normalizedWords(text: string): string[] {
  return normalize(text).split(" ").filter(Boolean);
}

function containsRun(words: string[], run: string[]): boolean {
  if (run.length === 0) return false;
  return words.some((_, start) => run.every((word, i) => words[start + i] === word));
}

/** `table[i][j]` is the edit distance between the first `i` reference and first `j` heard words. */
function distances(ref: string[], hyp: string[]): number[][] {
  const table = [Array.from({ length: hyp.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= ref.length; i++) {
    const row = [i];
    for (let j = 1; j <= hyp.length; j++) {
      const substitution = table[i - 1]![j - 1]! + (ref[i - 1] === hyp[j - 1] ? 0 : 1);
      row.push(Math.min(substitution, table[i - 1]![j]! + 1, row[j - 1]! + 1));
    }
    table.push(row);
  }
  return table;
}

function align(ref: string[], hyp: string[]): WordEdit[] {
  const table = distances(ref, hyp);
  const edits: WordEdit[] = [];
  let i = ref.length;
  let j = hyp.length;
  while (i > 0 || j > 0) {
    const edit = lastEdit(table, ref, hyp, i, j);
    edits.push(edit);
    if (edit.op !== "insertion") i--;
    if (edit.op !== "deletion") j--;
  }
  return edits.reverse();
}

/** The edit that ends a cheapest path to `table[i][j]`, preferring match or substitution on a tie. */
function lastEdit(table: number[][], ref: string[], hyp: string[], i: number, j: number): WordEdit {
  if (i > 0 && j > 0) {
    const same = ref[i - 1] === hyp[j - 1];
    if (table[i]![j] === table[i - 1]![j - 1]! + (same ? 0 : 1)) {
      return { op: same ? "match" : "substitution", ref: ref[i - 1]!, hyp: hyp[j - 1]! };
    }
  }
  if (i > 0 && table[i]![j] === table[i - 1]![j]! + 1) return { op: "deletion", ref: ref[i - 1]! };
  return { op: "insertion", hyp: hyp[j - 1]! };
}
