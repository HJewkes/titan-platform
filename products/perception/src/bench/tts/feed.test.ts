import { describe, expect, it } from "vitest";
import { planSentences } from "./feed.js";

describe("planSentences", () => {
  it("closes each sentence when its last token arrives at 50 tokens per second, the first token at zero", () => {
    const plan = planSentences("One two three four five. Six seven eight?", 50);

    expect(plan).toEqual([
      { text: "One two three four five.", closeAtMs: 80 },
      { text: "Six seven eight?", closeAtMs: 140 },
    ]);
  });

  it("does not split on a dot inside a file name", () => {
    const plan = planSentences("Open tsconfig.json now. Done!", 50);

    expect(plan.map((s) => s.text)).toEqual(["Open tsconfig.json now.", "Done!"]);
  });

  it("closes trailing words with no full stop on the last token", () => {
    const plan = planSentences("It passed. Want me to push", 10);

    expect(plan).toEqual([
      { text: "It passed.", closeAtMs: 100 },
      { text: "Want me to push", closeAtMs: 500 },
    ]);
  });
});
