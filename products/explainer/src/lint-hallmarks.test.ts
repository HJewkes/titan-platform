import { describe, expect, it } from "vitest";
import { tourOf } from "./hallmark-fixtures.test-helpers.js";
import { hallmarkCheck } from "./lint-hallmarks.js";
import { lint, type BeatSpec } from "./voice-flow-fixtures.test-helpers.js";

describe("hallmark:named-before-defined", () => {
  const specs = (speaker: string, declarer: string): BeatSpec[] =>
    Array.from({ length: 10 }, (_, i): BeatSpec => {
      const id = `r${i + 1}`;
      const spoken = id === speaker ? "The pedal turns and torque reaches the wheel." : "The chain moves when the rider pushes down.";
      return [id, "ch1", "WHAT", spoken, id === declarer ? { new_terms: ["torque"] } : {}];
    });
  const rowFor = (speaker: string, declarer: string) => lint(tourOf(specs(speaker, declarer)), [hallmarkCheck]).get("hallmark:named-before-defined")!;

  it("errors when r9 speaks a term that r10 declares, naming the speaking beat", () => {
    expect(rowFor("r9", "r10")).toMatchObject({ severity: "error", pass: false, value: 1, detail_beats: ["r9"] });
  });

  it("passes when the declaring beat comes first", () => {
    expect(rowFor("r10", "r9")).toMatchObject({ pass: true, value: 0 });
  });
});
