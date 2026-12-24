import { describe, expect, it } from "vitest";
import { deriveEvalView } from "./eval-view.js";
import { goodScript } from "./lint-fixtures.test-helpers.js";
import { whyCheck } from "./lint-why.js";

const passes = (promise: string): boolean | undefined => {
  const good = goodScript();
  const script = { ...good, video: { ...good.video, promise } };
  return whyCheck({ script, view: deriveEvalView(script) }).find((r) => r.check_id === "Q-W5")?.pass;
};

describe("Q-W5 question promise", () => {
  it.each(["Why does your kettle whistle before it boils?", "Why does a bad label never reach you?"])("passes %s", (promise) => {
    expect(passes(promise)).toBe(true);
  });

  it.each(["A tour of three chapters", "Your kettle whistles before it boils.", "Would you like a tour of your kettle?"])("fails %s", (promise) => {
    expect(passes(promise)).toBe(false);
  });
});
