import { describe, expect, it } from "vitest";
import { rebuffer } from "./rebuffer.js";

const frame = (t_us: number, from: number) => ({
  t_us,
  sampleRate: 16_000,
  samples: Float32Array.from({ length: 320 }, (_, i) => (from + i) / 32_768),
});

describe("rebuffer", () => {
  it("regroups 20 ms frames into 512-sample chunks, carrying the remainder in order", () => {
    const buffer = rebuffer();

    const chunks = [frame(0, 0), frame(20_000, 320), frame(40_000, 640), frame(60_000, 960)].flatMap((f) => buffer.push(f));

    expect(chunks.map((c) => c.endUs)).toEqual([32_000, 64_000]);
    expect(chunks.map((c) => [c.pcm[0], c.pcm[511]])).toEqual([
      [0, 511],
      [512, 1023],
    ]);
  });

  it("refuses audio that is not 16 kHz", () => {
    expect(() => rebuffer().push({ t_us: 0, sampleRate: 48_000, samples: new Float32Array(960) })).toThrow(/16000 Hz/);
  });
});
