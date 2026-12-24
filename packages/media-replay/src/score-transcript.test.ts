import { describe, expect, it } from "vitest";
import type { Clip, ReplayEvent } from "./schemas.js";
import { transcriptLatency } from "./score-transcript.js";

const START_NS = 5_000_000_000n;

const at = (kind: ReplayEvent["kind"], clip_t_us: number, attrs?: Record<string, unknown>): ReplayEvent => ({
  kind,
  clip_t_us,
  host_ns: (START_NS + BigInt(clip_t_us) * 1000n).toString(),
  ...(attrs ? { attrs } : {}),
});

const frames = Array.from({ length: 200 }, (_, i) => at("frame", i * 20_000, { track: "audio", index: i }));

const clip = (labels: Clip["labels"]): Clip => ({
  id: "synthetic-1",
  set: "core",
  kind: "audio",
  sha256: "0".repeat(64),
  bytes: 0,
  ext: "wav",
  format: { sampleRate: 16_000, channels: 1, durationUs: 4_000_000 },
  source: { type: "generated", recipe: "fixture", params: {}, inputs: [], tools: {} },
  licence: { spdx: "CC0-1.0", readOn: "2026-01-01" },
  labels,
});

const labelled = clip({
  turns: [
    { t0_us: 500_000, t1_us: 1_000_000, end: "pause" },
    { t0_us: 1_600_000, t1_us: 2_000_000, end: "complete" },
  ],
});

describe("transcriptLatency", () => {
  it("measures the first partial from speech start and the last final from speech end", () => {
    const events = [...frames, at("partial", 800_000), at("partial", 1_900_000), at("final", 1_200_000), at("final", 2_900_000)];

    expect(transcriptLatency(labelled, events)).toEqual({ firstPartialMs: 300, finalMs: 900 });
  });

  it("is negative for a final that lands before the speech ends", () => {
    expect(transcriptLatency(labelled, [...frames, at("final", 1_750_000)])).toEqual({ finalMs: -250 });
  });

  it("is undefined without turn labels", () => {
    expect(transcriptLatency(clip({}), [...frames, at("final", 2_900_000)])).toBeUndefined();
    expect(transcriptLatency(clip({ turns: [] }), [...frames, at("final", 2_900_000)])).toBeUndefined();
  });

  it("is undefined without a partial or final event", () => {
    expect(transcriptLatency(labelled, frames)).toBeUndefined();
  });

  it("is undefined without the audio frames that carried the speech", () => {
    expect(transcriptLatency(labelled, [at("partial", 800_000), at("final", 2_900_000)])).toBeUndefined();
  });
});
