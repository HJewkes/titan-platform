import { describe, expect, it } from "vitest";
import { fakeVad, ofKind, replayTones } from "./fakes.test-helpers.js";
import { parseSileroParams, sileroPipeline } from "./silero.js";

const V4_LISTENER = { version: "v4" as const, enterThreshold: 0.5, exitThreshold: 0.35, hangoverMs: 400 };

describe("silero", () => {
  it("emits an endpoint when the segmenter's hangover closes the utterance, not before", async () => {
    // A 300 ms pause sits under the 400 ms hangover; the segmenter closes on the 13th silent 32 ms chunk (416 ms).
    const events = await replayTones(sileroPipeline(fakeVad(), V4_LISTENER), [[0, 1_280_000], [1_580_000, 2_560_000]], 2_560_000);

    expect(ofKind(events, "endpoint").map((e) => e.attrs?.closed_us)).toEqual([2_976_000]);
  });

  it("logs each chunk's probability for the VAD scorer", async () => {
    const events = await replayTones(sileroPipeline(fakeVad(0.9, 0.05), V4_LISTENER), [[0, 64_000]], 128_000, 0);

    expect(ofKind(events, "vad").map((e) => e.attrs?.p)).toEqual([0.9, 0.9, 0.05, 0.05]);
  });

  it("drops a blip shorter than the minimum speech length without an endpoint", async () => {
    const events = await replayTones(sileroPipeline(fakeVad(), { ...V4_LISTENER, minSpeechMs: 200 }), [[0, 96_000]], 96_000);

    expect(ofKind(events, "endpoint")).toEqual([]);
  });

  it("refuses an unknown model version", () => {
    expect(() => parseSileroParams({ ...V4_LISTENER, version: "v5" })).toThrow(/version/);
  });
});
