import { describe, expect, it } from "vitest";
import { termRecall, wordErrorRate } from "./wer.js";

const PNPM = { term: "pnpm", aliases: ["p n p m"] };

describe("wordErrorRate", () => {
  it("counts a word heard after the end of the reference as one insertion", () => {
    const result = wordErrorRate("the cat sat", "the cat sat down");

    expect(result).toMatchObject({ insertions: 1, substitutions: 0, deletions: 0, refWords: 3 });
    expect(result.wer).toBeCloseTo(1 / 3);
    expect(result.alignment.at(-1)).toEqual({ op: "insertion", hyp: "down" });
  });

  it("counts a wrong word as one substitution, not a deletion plus an insertion", () => {
    const result = wordErrorRate("the cat sat", "the bat sat");

    expect(result).toMatchObject({ substitutions: 1, deletions: 0, insertions: 0 });
    expect(result.alignment).toEqual([
      { op: "match", ref: "the", hyp: "the" },
      { op: "substitution", ref: "cat", hyp: "bat" },
      { op: "match", ref: "sat", hyp: "sat" },
    ]);
  });

  it("prefers two substitutions over a deletion and an insertion of equal cost", () => {
    const result = wordErrorRate("cat sat", "sat down");

    expect(result).toMatchObject({ substitutions: 2, deletions: 0, insertions: 0, wer: 1 });
  });

  it("counts an unheard word as one deletion", () => {
    const result = wordErrorRate("the cat sat", "the sat");

    expect(result).toMatchObject({ deletions: 1, substitutions: 0, insertions: 0 });
    expect(result.alignment[1]).toEqual({ op: "deletion", ref: "cat" });
  });

  it("ignores case and punctuation", () => {
    expect(wordErrorRate("The cat, sat.", "the cat sat").wer).toBe(0);
  });

  it("scores 0 when the reference and the hypothesis are both empty", () => {
    expect(wordErrorRate("", " . ")).toEqual({
      wer: 0,
      substitutions: 0,
      deletions: 0,
      insertions: 0,
      refWords: 0,
      alignment: [],
    });
  });

  it("scores Infinity and counts every heard word when the reference is empty", () => {
    const result = wordErrorRate("", "the cat");

    expect(result).toMatchObject({ wer: Infinity, insertions: 2, refWords: 0 });
  });
});

describe("termRecall", () => {
  it("counts a term as heard through a spoken alias", () => {
    const result = termRecall([PNPM], "run P N P M install");

    expect(result).toEqual({ recall: 1, terms: [{ term: "pnpm", heard: true }] });
  });

  it.each(["p m", "stop n p map"])("does not hear the alias inside %j", (heard) => {
    expect(termRecall([PNPM], heard).recall).toBe(0);
  });

  it("reports the share of terms heard", () => {
    const result = termRecall([PNPM, { term: "vitest", aliases: ["vitest", "v test"] }], "run v test");

    expect(result.recall).toBe(0.5);
    expect(result.terms.map((hit) => hit.heard)).toEqual([false, true]);
  });

  it("never hears an alias that normalises to nothing", () => {
    expect(termRecall([{ term: "dot", aliases: ["."] }], "the cat").recall).toBe(0);
  });

  it("scores 1 when there are no terms to hear", () => {
    expect(termRecall([], "the cat")).toEqual({ recall: 1, terms: [] });
  });
});
