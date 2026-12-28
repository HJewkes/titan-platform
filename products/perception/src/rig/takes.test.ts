import { describe, expect, it } from "vitest";
import { readTakesRule, scheduleTakes, type CatalogueClip } from "./takes.js";

const rule = readTakesRule();
const clips: CatalogueClip[] = [
  ...Array.from({ length: 12 }, (_, i) => ({ id: `rig-replies/r${i}/af_heart`, durationMs: 9_000 + i * 2_000 })),
  { id: "rig-replies/short/af_heart", durationMs: 4_000 },
  ...Array.from({ length: 6 }, (_, i) => ({ id: `owner-sim/interruption/i0${i}/am_michael`, durationMs: 2_000 })),
  { id: "gen-tech/t01/am_michael", durationMs: 4_000 },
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
    const takes = scheduleTakes(rule, clips, options).filter((t) => t.ownerId !== undefined && t.type !== "ownerOnly");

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

  it("draws replies and interruptions from the rig sets, never from another set in the corpus", () => {
    const takes = scheduleTakes(rule, clips, options);

    expect(takes.filter((t) => t.type !== "ownerOnly").every((t) => t.replyId!.startsWith("rig-replies/"))).toBe(true);
    const interruptions = takes.filter((t) => t.type === "interruption");
    expect(interruptions.every((t) => t.ownerId!.startsWith("owner-sim/interruption/"))).toBe(true);
  });

  it("schedules owner-only takes as silence around one interruption clip, with no reply", () => {
    const ownerOnly = scheduleTakes(rule, clips, options).filter((t) => t.type === "ownerOnly");

    expect(ownerOnly).toHaveLength(10);
    for (const take of ownerOnly) {
      expect(take.replyId).toBeUndefined();
      expect(take.ownerId!.startsWith("owner-sim/interruption/")).toBe(true);
      expect(take.onsetMs).toBe(1_000);
      expect(take.replyMs).toBe(1_000 + 2_000 + 1_000);
    }
  });

  it("draws the same replies and owner clips in every condition, so a none run is the bypass twin of the others", () => {
    const untagged = (condition: "none" | "aec3" | "vp") => scheduleTakes(rule, clips, { ...options, condition }).map(({ condition: _, ...take }) => take);

    expect(untagged("vp")).toEqual(untagged("none"));
    expect(untagged("aec3")).toEqual(untagged("none"));
  });

  it("names the empty pool when a row asks for clips the corpus does not have", () => {
    const withoutStops = clips.filter((c) => !c.id.startsWith("owner-sim/stop/"));

    expect(() => scheduleTakes(rule, withoutStops, options)).toThrow("pool stopWord has no clips in the corpus");
  });
});
