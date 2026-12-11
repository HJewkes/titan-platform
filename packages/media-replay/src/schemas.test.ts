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
    const { licence: _dropped, ...clip } = generatedClip();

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
