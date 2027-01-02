import { describe, expect, it } from "vitest";
import { registerCheck } from "./lint-register.js";
import { writingGateCheck } from "./lint-writing-gate.js";
import { lint, tour, type BeatSpec } from "./voice-flow-fixtures.test-helpers.js";

// Synthetic kettle lines. SHORT is 8 words; LONG is 19.
const SHORT = "The kettle sits on the stove all day.";
const LONG = "The kettle on the back burner hums for a long while before it starts to whistle at the cook.";

const repeat = (line: string, n: number): string[] => Array.from({ length: n }, () => line);
const tourOf = (lines: readonly string[]) => tour(lines.map((line, i): BeatSpec => [`b${i + 1}`, "ch1", "WHAT", line]), { thesis_refs: ["b1", "b2", "b3"] });

describe("Q-V16 at L0", () => {
  it("fails a script/v1 tour in the short register as an error row, and adds no other row", () => {
    const rows = lint(tourOf(repeat(SHORT, 25)), [writingGateCheck]);

    expect([...rows.keys()]).toEqual(["writing:short-register"]);
    expect(rows.get("writing:short-register")).toMatchObject({ severity: "error", pass: false, value: 8, threshold: 12 });
  });

  it("is a passing warning on a 120-word tour", () => {
    expect(lint(tourOf(repeat(SHORT, 15)), [writingGateCheck]).get("writing:short-register")).toMatchObject({ severity: "warning", pass: true });
  });
});

describe("the owner's report-only overrides", () => {
  const STOCK = "The kettle matters most to the cook, and the cook matters most to the kettle.";

  it("keep register:phrases passing at L0, with its value", () => {
    const row = lint(tourOf([...repeat(LONG, 20), STOCK, STOCK, STOCK]), [registerCheck]).get("register:phrases")!;

    expect(row.value).toBeGreaterThan(row.threshold);
    expect(row.pass).toBe(true);
  });
});
