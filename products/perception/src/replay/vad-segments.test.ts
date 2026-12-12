import type { ReplayEvent } from "@titan-design/media-replay";
import { describe, expect, it } from "vitest";
import { syntheticClip } from "./fixtures.test-helpers.js";
import { scoreSets } from "./score.js";
import { segmentVadScore } from "./vad-segments.js";

const CHUNK_US = 32_000;

/** One `vad` event per 32 ms chunk, each run of `[probability, chunks]` after the last. */
function vadRuns(...runs: [number, number][]): ReplayEvent[] {
  const ps = runs.flatMap(([p, n]) => Array.from({ length: n }, () => p));
  return ps.map((p, i) => ({ kind: "vad", clip_t_us: i * CHUNK_US, host_ns: String(i * CHUNK_US * 1000), attrs: { p } }));
}

const chunkUs = (n: number) => n * CHUNK_US;
const DEFAULTS = { enterThreshold: 0.5, exitThreshold: 0.35, hangoverMs: 400, minSpeechMs: 200 };

describe("segmentVadScore", () => {
  it("counts a kept segment outside speech as a false onset but not a blip under the minimum speech", () => {
    const events = vadRuns([0.1, 20], [0.9, 2], [0.1, 20], [0.9, 10], [0.1, 20]);

    const score = segmentVadScore([], events, DEFAULTS);

    expect(score).toMatchObject({ kept: 1, falseOnsets: 1 });
  });

  it("keeps one segment through a dip that stays above the exit threshold", () => {
    const events = vadRuns([0.1, 10], [0.9, 10], [0.4, 20], [0.9, 10], [0.1, 20]);

    const score = segmentVadScore([], events, DEFAULTS);

    expect(score).toMatchObject({ kept: 1, falseOnsets: 1 });
  });

  it("does not count a segment starting inside a turn, and hits only the turns a kept segment reaches", () => {
    const turns = [{ t0_us: chunkUs(10), t1_us: chunkUs(30), end: "complete" as const }, { t0_us: chunkUs(60), t1_us: chunkUs(80), end: "complete" as const }];
    const events = vadRuns([0.1, 12], [0.9, 15], [0.1, 60]);

    const score = segmentVadScore(turns, events, DEFAULTS);

    expect(score).toEqual({ kept: 1, falseOnsets: 0, turns: 2, turnsHit: 1, speechFrames: 40, coveredSpeechFrames: 15 });
  });

  it("closes a segment still open at the clip end", () => {
    const score = segmentVadScore([], vadRuns([0.1, 5], [0.9, 10]), DEFAULTS);

    expect(score).toMatchObject({ kept: 1, falseOnsets: 1 });
  });

  it("is absent for a log with no probabilities", () => {
    expect(segmentVadScore([], [], DEFAULTS)).toBeUndefined();
  });
});

describe("scoreSets segment pooling", () => {
  const bed = syntheticClip({ id: "noise/a", set: "noise", durationUs: chunkUs(60), labels: { addressed: false, noise: { class: "fan", clipId: "noise/a" } } });
  const burst = new Map([[bed.id, vadRuns([0.1, 20], [0.9, 10], [0.1, 30])]]);

  it("reads the run's minimum speech, so a 320 ms burst is a false onset at 200 ms and none at 400 ms", () => {
    const [at200] = scoreSets([bed], burst, [], { segmenter: { ...DEFAULTS, minSpeechMs: 200 } });
    const [at400] = scoreSets([bed], burst, [], { segmenter: { ...DEFAULTS, minSpeechMs: 400 } });

    expect(at200!.vad?.segments).toMatchObject({ falseOnsets: 1, kept: 1 });
    expect(at400!.vad?.segments).toMatchObject({ falseOnsets: 0, kept: 0 });
    expect(at400!.vad?.falseOnsets).toBe(1);
  });

  it("rates segment false onsets over the per-frame non-speech hours", () => {
    const [row] = scoreSets([bed], burst, [], { segmenter: DEFAULTS });

    expect(row!.vad!.segments!.falseOnsetsPerHour).toBeCloseTo(1 / row!.vad!.nonSpeechHours, 6);
  });
});
