import { describe, expect, it } from "vitest";
import { fakeClock, fakeEngine } from "./fakes.test-helpers.js";
import { replyMetrics, timeReply, type SentenceTiming } from "./measure.js";

const sentence = (readyMs: number, audioMs: number, startMs = readyMs - 100): SentenceTiming => ({ closeAtMs: 0, startMs, firstAudioMs: readyMs, readyMs, audioMs });

describe("replyMetrics", () => {
  it("counts an underrun when the next sentence is ready only after the previous one has finished playing", () => {
    const metrics = replyMetrics([sentence(300, 1000), sentence(1500, 500)]);

    expect(metrics.underruns).toBe(1);
    expect(metrics.underrunMs).toBe(200);
  });

  it("carries a late start forward, so later sentences play after the delayed one", () => {
    const metrics = replyMetrics([sentence(0, 1000), sentence(1200, 1000), sentence(2100, 500)]);

    expect(metrics.underrunMs).toBe(200);
    expect(metrics.underruns).toBe(1);
  });

  it("gives RTF as synthesis time over audio time", () => {
    const metrics = replyMetrics([sentence(200, 1000, 0), sentence(500, 1000, 200)]);

    expect(metrics.rtf).toBeCloseTo(0.25);
  });
});

describe("timeReply", () => {
  it("takes a streaming engine's first chunk as first audio, not the end of synthesis", async () => {
    const clock = fakeClock();
    const engine = fakeEngine(clock, { synthMs: 300, firstChunkMs: 120 });

    const [first] = await timeReply(engine, [{ text: "Done.", closeAtMs: 0 }], clock);

    expect(first?.firstAudioMs).toBe(120);
    expect(first?.readyMs).toBe(300);
  });

  it("starts a sentence that closed during the previous synthesis as soon as that synthesis ends", async () => {
    const clock = fakeClock();
    const engine = fakeEngine(clock, { synthMs: 200 });

    const timings = await timeReply(engine, [{ text: "A.", closeAtMs: 20 }, { text: "B.", closeAtMs: 60 }], clock);

    expect(timings.map((t) => t.startMs)).toEqual([20, 220]);
  });
});
