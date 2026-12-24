import { describe, expect, it } from "vitest";
import type { Clip, ReplayEvent } from "./schemas.js";
import { endpointClassifierScore, latencyStats, scoreClip, scoreTurnEnds, wakesPerHour } from "./score.js";

const START_NS = 5_000_000_000n;

/** Events as a perfectly paced run would log them: host time is start plus clip time. */
const at = (kind: ReplayEvent["kind"], clip_t_us: number, attrs?: Record<string, unknown>): ReplayEvent => ({
  kind,
  clip_t_us,
  host_ns: (START_NS + BigInt(clip_t_us) * 1000n).toString(),
  ...(attrs ? { attrs } : {}),
});

function audioFrames(untilUs: number): ReplayEvent[] {
  return Array.from({ length: untilUs / 20_000 }, (_, i) => at("frame", i * 20_000, { track: "audio", index: i }));
}

const turns = [
  { t0_us: 0, t1_us: 1_000_000, end: "pause" as const },
  { t0_us: 1_600_000, t1_us: 2_000_000, end: "complete" as const },
  { t0_us: 3_000_000, t1_us: 4_000_000, end: "complete" as const },
];

describe("scoreTurnEnds", () => {
  it("counts an endpoint 200 ms into a pause as an early close and one 500 ms after t1 as a +500 ms hit", () => {
    const events = [...audioFrames(5_000_000), at("endpoint", 1_200_000), at("endpoint", 2_500_000), at("endpoint", 3_900_000)];

    const score = scoreTurnEnds(turns, events, { matchWindowUs: 200_000 });

    expect(score.earlyCloseRate).toBe(1);
    expect(score.recall).toBe(1);
    expect(score.latencyMs).toEqual([500, -100]);
  });

  it("misses a complete turn whose first endpoint lands after the next turn starts", () => {
    const events = [...audioFrames(5_000_000), at("endpoint", 4_100_000)];

    const score = scoreTurnEnds(turns, events, { matchWindowUs: 200_000 });

    expect(score.hits).toBe(1);
    expect(score.recall).toBe(0.5);
    expect(score.earlyCloseRate).toBe(0);
  });
});

describe("wakesPerHour", () => {
  it("reports two wakes on a 30 minute unaddressed clip as 4 false wakes per hour", () => {
    const events = [at("wake", 60_000_000), at("wake", 900_000_000)];

    expect(wakesPerHour(events, 1_800_000_000, false)).toEqual({ wakesPerHour: 4, falseWakesPerHour: 4 });
  });

  it("counts no false wakes on an addressed clip", () => {
    expect(wakesPerHour([at("wake", 0)], 1_800_000_000, true).falseWakesPerHour).toBe(0);
  });
});

describe("latencyStats", () => {
  it("interpolates percentiles over signed values", () => {
    const stats = latencyStats([-100, 0, 100, 200, 300, 400, 500, 600, 700, 800, 900]);

    expect(stats).toEqual({ n: 11, p10: 0, p50: 400, p90: 800, p95: 850 });
  });

  it("returns no percentiles for no values", () => {
    expect(latencyStats([])).toEqual({ n: 0, p10: undefined, p50: undefined, p90: undefined, p95: undefined });
  });
});

const clip = (labels: Clip["labels"]): Clip => ({
  id: "synthetic-1",
  set: "core",
  kind: "audio",
  sha256: "0".repeat(64),
  bytes: 0,
  ext: "wav",
  format: { sampleRate: 16_000, channels: 1, durationUs: 5_000_000 },
  source: { type: "generated", recipe: "fixture", params: {}, inputs: [], tools: {} },
  licence: { spdx: "CC0-1.0", readOn: "2026-01-01" },
  labels,
});

describe("scoreClip", () => {
  it("scores the final text for WER and term recall, taking aliases from options", () => {
    const events = [at("final", 1_000_000, { text: "install it with" }), at("final", 2_000_000, { text: "p n p m" })];
    const labelled = clip({ transcript: "install it with pnpm", terms: ["pnpm"] });

    const score = scoreClip(labelled, events, { terms: [{ term: "pnpm", aliases: ["p n p m"] }] });

    expect(score.wer?.substitutions).toBe(1);
    expect(score.terms?.recall).toBe(1);
  });

  it("predicts complete from the clip's last classifier decision, never from a fallback or tail endpoint", () => {
    const decision = (complete: boolean, t_us: number) => at("note", t_us, { model: "smart-turn", probability: complete ? 0.9 : 0.1, complete });
    const fallback = at("endpoint", 4_000_000, { reason: "fallback" });
    const outcomes = [
      scoreClip(clip({ endpoint: true }), [decision(false, 1_000_000), decision(true, 3_000_000)]).endpoint,
      scoreClip(clip({ endpoint: false }), [decision(true, 1_000_000), decision(false, 3_000_000), fallback]).endpoint,
      scoreClip(clip({ endpoint: true }), [fallback]).endpoint,
      scoreClip(clip({ endpoint: false }), [decision(true, 3_000_000)]).endpoint,
    ];

    expect(outcomes).toEqual(["tp", "tn", "fn", "fp"]);
    expect(endpointClassifierScore(["tp", "fp", "fn"])).toEqual({ precision: 0.5, recall: 0.5 });
  });
});

describe("scoreClip bench scorers", () => {
  const speech = { turns: [{ t0_us: 0, t1_us: 1_000_000, end: "complete" as const }] };

  it("adds transcript, vad and keyword scores when their events and labels are present", () => {
    const events = [
      ...audioFrames(2_000_000),
      at("partial", 300_000),
      at("final", 1_400_000),
      at("vad", 500_000, { p: 0.6 }),
      at("wake", 600_000, { phrase: "hey coach" }),
    ];
    const labels = { ...speech, events: [{ t_us: 500_000, kind: "keyword", attrs: { phrase: "hey coach" } }] };

    const score = scoreClip(clip(labels), events, { vadThreshold: 0.7, keywordWindowUs: 200_000 });

    expect(score.transcript).toEqual({ firstPartialMs: 300, finalMs: 400 });
    expect(score.vad?.speechRecall).toBe(0);
    expect(score.keyword).toMatchObject({ spoken: 1, hits: 1, falseAccepts: 0 });
  });

  it("omits them on a clip with no turns, keyword labels or phrased wakes", () => {
    const score = scoreClip(clip({}), [at("wake", 0), at("vad", 0, { p: 0.9 }), at("final", 0)]);

    expect(score).not.toHaveProperty("transcript");
    expect(score).not.toHaveProperty("vad");
    expect(score).not.toHaveProperty("keyword");
  });
});
