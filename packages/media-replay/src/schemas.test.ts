import { describe, expect, it } from "vitest";
import { ClipSchema, ReplayEventSchema, parseManifest } from "./schemas.js";

const SHA = "a".repeat(64);

function generatedClip(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "turns-001",
    set: "gen-turns",
    kind: "audio",
    sha256: SHA,
    bytes: 64_044,
    ext: "wav",
    format: { sampleRate: 16_000, channels: 1, durationUs: 2_000_000 },
    source: { type: "generated", recipe: "concat", params: { gapsMs: [300] }, inputs: [SHA], tools: { engine: "1.0.0" } },
    licence: { spdx: "CC0-1.0", readOn: "2026-01-01" },
    labels: { transcript: "so the bracket is loose", turns: [{ t0_us: 0, t1_us: 500_000, end: "pause" }] },
    ...overrides,
  };
}

const pulledSource = {
  type: "pulled",
  url: "https://example.com/watch?v=synthetic",
  range: { t0_us: 0, t1_us: 10_000_000 },
  retrieved: "2026-01-01",
};

describe("ClipSchema", () => {
  it("accepts a generated clip with labels in integer microseconds", () => {
    expect(ClipSchema.safeParse(generatedClip()).success).toBe(true);
  });

  it("rejects a clip with no licence", () => {
    const clip = generatedClip();
    delete clip.licence;

    expect(ClipSchema.safeParse(clip).success).toBe(false);
  });

  it("rejects a pulled clip that does not carry local: true", () => {
    expect(ClipSchema.safeParse(generatedClip({ source: pulledSource })).success).toBe(false);
    expect(ClipSchema.safeParse(generatedClip({ source: { ...pulledSource, local: false } })).success).toBe(false);
    expect(ClipSchema.safeParse(generatedClip({ source: { ...pulledSource, local: true } })).success).toBe(true);
  });

  it("rejects fractional microsecond times", () => {
    const labels = { turns: [{ t0_us: 0, t1_us: 500_000.5, end: "complete" }] };

    expect(ClipSchema.safeParse(generatedClip({ labels })).success).toBe(false);
  });

  it("accepts a video clip format", () => {
    const format = { width: 320, height: 180, fps: 30, durationUs: 30_000_000 };

    expect(ClipSchema.safeParse(generatedClip({ kind: "video", ext: "mp4", format })).success).toBe(true);
  });

  it("keeps both the audio and the video format fields of an av clip", () => {
    const format = { sampleRate: 48_000, channels: 2, width: 320, height: 180, fps: 30, durationUs: 30_000_000 };

    expect(ClipSchema.parse(generatedClip({ kind: "av", ext: "mp4", format })).format).toEqual(format);
  });

  it("accepts an av clip that carries only video format fields", () => {
    const format = { width: 320, height: 180, fps: 30, durationUs: 30_000_000 };

    expect(ClipSchema.parse(generatedClip({ kind: "av", ext: "mp4", format })).format).toEqual(format);
  });

  it("rejects a video clip with an audio-only format", () => {
    expect(ClipSchema.safeParse(generatedClip({ kind: "video", ext: "mp4" })).success).toBe(false);
  });

  it.each([
    ["word", { words: [{ word: "loose", t0_us: 500_000, t1_us: 499_999 }] }],
    ["turn", { turns: [{ t0_us: 500_000, t1_us: 499_999, end: "pause" }] }],
  ])("rejects a %s label that ends before it starts", (_name, labels) => {
    expect(ClipSchema.safeParse(generatedClip({ labels })).success).toBe(false);
  });

  it("accepts word and turn labels of zero length", () => {
    const labels = { words: [{ word: "loose", t0_us: 500_000, t1_us: 500_000 }], turns: [{ t0_us: 500_000, t1_us: 500_000, end: "pause" }] };

    expect(ClipSchema.safeParse(generatedClip({ labels })).success).toBe(true);
  });
});

describe("parseManifest", () => {
  it("rejects duplicate clip ids", () => {
    expect(() => parseManifest({ version: 1, clips: [generatedClip(), generatedClip()] })).toThrow(/duplicate clip id/);
  });

  it("returns the parsed clips", () => {
    expect(parseManifest({ version: 1, clips: [generatedClip()] }).clips[0]!.id).toBe("turns-001");
  });
});

describe("ReplayEventSchema", () => {
  it("keeps host_ns as a decimal bigint string", () => {
    const event = { kind: "endpoint", clip_t_us: 1_500_000, host_ns: "123456789012345678" };

    expect(ReplayEventSchema.parse(event).host_ns).toBe("123456789012345678");
    expect(ReplayEventSchema.safeParse({ ...event, host_ns: 12 }).success).toBe(false);
  });
});
