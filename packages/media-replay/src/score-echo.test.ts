import { describe, expect, it } from "vitest";
import { echoScore } from "./score-echo.js";

const RATE = 8_000;

const tone = (seconds: number, amplitude: number) =>
  Float32Array.from({ length: seconds * RATE }, (_, n) => amplitude * Math.sin((2 * Math.PI * 440 * n) / RATE));

describe("echoScore", () => {
  it("gives 20 dB of ERLE when the processed stream is the raw one at a tenth of its amplitude", () => {
    const raw = tone(5, 0.5);
    const processed = raw.map((v) => v * 0.1);

    const score = echoScore({ raw, processed, sampleRate: RATE, replyOnlySpans: [{ t0_us: 0, t1_us: 5_000_000 }], warmupUs: 0 });

    expect(score.main.windows).toBe(10);
    for (const erle of score.main.erleDb) expect(erle).toBeCloseTo(20, 6);
  });

  it("keeps windows that start inside the warm-up out of the main figure", () => {
    const raw = tone(5, 0.5);
    const processed = raw.map((v, n) => v * (n < 3 * RATE ? 1 : 0.1));

    const score = echoScore({ raw, processed, sampleRate: RATE, replyOnlySpans: [{ t0_us: 0, t1_us: 5_000_000 }], warmupUs: 3_000_000 });

    expect(score.warmup.windows).toBe(6);
    expect(score.main.windows).toBe(4);
    expect(Math.min(...score.main.erleDb)).toBeCloseTo(20, 6);
    for (const erle of score.warmup.erleDb) expect(erle).toBeCloseTo(0, 6);
  });

  it("reports the residual level in dBFS and the speech-like share of VAD frames inside reply-only spans", () => {
    const processed = tone(2, 0.1 * Math.SQRT2);
    const p = Array.from({ length: 100 }, (_, i) => (i % 4 === 0 ? 0.9 : 0.1));

    const score = echoScore({
      processed,
      sampleRate: RATE,
      replyOnlySpans: [{ t0_us: 0, t1_us: 1_000_000 }],
      warmupUs: 0,
      vad: { p, frameUs: 20_000, threshold: 0.5 },
    });

    expect(score.main.residualDbfs).toHaveLength(2);
    for (const level of score.main.residualDbfs) expect(level).toBeCloseTo(-20, 1);
    expect(score.main.erleDb).toEqual([]);
    expect(score.main.vadFrames).toBe(50);
    expect(score.main.speechShare).toBe(13 / 50);
  });

  it("refuses raw and processed streams of different lengths", () => {
    expect(() => echoScore({ raw: tone(1, 1), processed: tone(2, 1), sampleRate: RATE, replyOnlySpans: [], warmupUs: 0 })).toThrow(/sample-paired/);
  });
});
