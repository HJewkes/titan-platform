import type { ReplayEvent } from "@titan-design/media-replay";
import { describe, expect, it } from "vitest";
import { syntheticClip } from "./fixtures.test-helpers.js";
import { poissonUpper95, scoreSets } from "./score.js";

const HOUR_US = 3_600_000_000;
const event = (kind: ReplayEvent["kind"], t_us: number, attrs?: Record<string, unknown>): ReplayEvent => ({ kind, clip_t_us: t_us, host_ns: String(t_us * 1000), ...(attrs ? { attrs } : {}) });

/** A `vad` event every 100 ms, speaking from `fromUs` to `toUs`. */
function vadTrack(durationUs: number, fromUs: number, toUs: number): ReplayEvent[] {
  return Array.from({ length: durationUs / 100_000 }, (_, i) => event("vad", i * 100_000, { p: i * 100_000 >= fromUs && i * 100_000 < toUs ? 0.9 : 0.1 }));
}

describe("scoreSets pooling of the bench scores", () => {
  it("counts false onsets on a noise bed that has no turns label", () => {
    const bed = syntheticClip({ id: "noise/a", set: "noise", durationUs: 10_000_000, labels: { addressed: false } });

    const [row] = scoreSets([bed], new Map([[bed.id, vadTrack(10_000_000, 2_000_000, 4_000_000)]]), []);

    expect(row!.vad).toMatchObject({ falseOnsets: 1, speechRecall: undefined });
    expect(row!.vad!.falseOnsetsPerHour).toBeCloseTo(360, 0);
  });

  it("counts the hours of a clip with no wake once the run sets a keyword window", () => {
    const quiet = syntheticClip({ id: "talk/a", set: "talk", durationUs: HOUR_US, labels: { addressed: false } });
    const busy = syntheticClip({ id: "talk/b", set: "talk", durationUs: HOUR_US, labels: { addressed: false } });
    const byClip = new Map([[quiet.id, []], [busy.id, [event("wake", 5_000_000, { phrase: "hey coach" })]]]);

    const [row] = scoreSets([quiet, busy], byClip, [], { keywordWindowUs: 1_500_000 });

    expect(row!.keyword).toMatchObject({ falseAccepts: 1, hours: 2, falseAcceptsPerHour: 0.5 });
  });

  it("pools CPU, RSS and cold load from resource notes", () => {
    const clip = syntheticClip({ id: "turns/a", set: "turns", durationUs: 1_000_000, labels: {} });
    const notes = [event("note", 0, { load_ms: 120 }), event("note", 0, { cpu: 40, rss: 2 ** 20 }), event("note", 0, { cpu: 60, rss: 3 * 2 ** 20 })];

    const [row] = scoreSets([clip], new Map([[clip.id, notes]]), []);

    expect(row!.resources).toMatchObject({ rssPeakMb: 3, loadMs: 120, cpuPct: { n: 2, p50: 50 } });
  });

  it("adds none of the bench fields for a run that produced none of their events", () => {
    const clip = syntheticClip({ id: "turns/a", set: "turns", durationUs: 1_000_000, labels: { turns: [{ t0_us: 0, t1_us: 500_000, end: "complete" }] } });

    const [row] = scoreSets([clip], new Map([[clip.id, [event("endpoint", 600_000)]]]), []);

    expect(["transcript", "vad", "keyword", "resources"].filter((k) => k in row!)).toEqual([]);
  });
});

describe("poissonUpper95", () => {
  it("bounds zero events at the rule of three and grows with the count", () => {
    expect(poissonUpper95(0)).toBeCloseTo(2.996, 2);
    expect(poissonUpper95(5)).toBeCloseTo(10.51, 1);
  });
});
