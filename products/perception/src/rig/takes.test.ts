import { describe, expect, it } from "vitest";
import { readTakesRule, scheduleTakes, type CatalogueClip } from "./takes.js";

const rule = readTakesRule();
const clips: CatalogueClip[] = [
  ...Array.from({ length: 12 }, (_, i) => ({ id: `ls-dev-full/r${i}`, durationMs: 9_000 + i * 2_000 })),
  { id: "ls-dev-full/short", durationMs: 4_000 },
  ...Array.from({ length: 6 }, (_, i) => ({ id: `gen-tech/t0${i}/am_michael`, durationMs: 4_000 })),
  ...Array.from({ length: 4 }, (_, i) => ({ id: `owner-sim/stop/s${i}`, durationMs: 1_000 })),
  ...Array.from({ length: 4 }, (_, i) => ({ id: `owner-sim/backchannel/b${i}`, durationMs: 800 })),
];
const options = { row: "headline", volume: "mid", condition: "aec3" as const };

describe("rig take scheduler", () => {
  it("gives the same take list for the same seed and a different one for another seed", () => {
    const first = scheduleTakes(rule, clips, options);
    const again = scheduleTakes(rule, [...clips].reverse(), options);
    const other = scheduleTakes(rule, clips, { ...options, seed: rule.seed + 1 });

    expect(again).toEqual(first);
    expect(other).not.toEqual(first);
    expect(first.filter((t) => t.type === "interruption")).toHaveLength(30);
  });

  it("starts every owner clip at least 3 s into its reply and at least 2 s before the reply ends", () => {
    const takes = scheduleTakes(rule, clips, options).filter((t) => t.ownerId !== undefined);

    expect(takes.length).toBe(50);
    for (const take of takes) {
      expect(take.onsetMs!).toBeGreaterThanOrEqual(3_000);
      expect(take.onsetMs!).toBeLessThanOrEqual(Math.min(15_000, take.replyMs - 2_000));
    }
  });

  it("fills the reply-only minutes and tags every take with the run's volume and condition", () => {
    const replyOnly = scheduleTakes(rule, clips, options).filter((t) => t.type === "replyOnly");

    expect(replyOnly.reduce((sum, t) => sum + t.replyMs, 0)).toBeGreaterThanOrEqual(20 * 60_000);
    expect(new Set(replyOnly.map((t) => `${t.volume}/${t.condition}`))).toEqual(new Set(["mid/aec3"]));
  });

  it("names the empty pool when a row asks for clips the corpus does not have", () => {
    const withoutStops = clips.filter((c) => !c.id.startsWith("owner-sim/stop/"));

    expect(() => scheduleTakes(rule, withoutStops, options)).toThrow("pool stopWord has no clips in the corpus");
  });
});
