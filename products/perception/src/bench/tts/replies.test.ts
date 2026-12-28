import { describe, expect, it } from "vitest";
import { planSentences } from "./feed.js";
import { defaultRepliesFile, readReplies, spokenSentence } from "./replies.js";

describe("bench/replies.json", () => {
  const rule = readReplies(defaultRepliesFile());

  it("holds 20 replies of 1 to 4 sentences, fed at 50 tokens per second after 3 warm-ups", () => {
    const counts = rule.replies.map((r) => planSentences(r.text, rule.tokensPerSecond).length);

    expect(rule.replies).toHaveLength(20);
    expect(Math.min(...counts)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...counts)).toBeLessThanOrEqual(4);
    expect([rule.tokensPerSecond, rule.warmups]).toEqual([50, 3]);
  });

  it("gives every reply a code identifier that has a reading", () => {
    const bare = rule.replies.filter((r) => spokenSentence(r.text, rule.readings) === r.text);

    expect(bare.map((r) => r.id)).toEqual([]);
  });
});

describe("spokenSentence", () => {
  it("swaps a written identifier for its reading only as a whole word", () => {
    const readings = [{ written: "zod", spoken: "zod" }, { written: "vitest", spoken: "vee test" }];

    expect(spokenSentence("Run vitest, not vitestx.", readings)).toBe("Run vee test, not vitestx.");
  });
});
