import { describe, expect, it } from "vitest";
import { fakeVad, ofKind, replayTones } from "./fakes.test-helpers.js";
import { parseSilenceTimerParams, silenceTimer, speechGate } from "./silence-timer.js";

// 1.28 s is a whole number of both 20 ms harness frames and 32 ms Silero chunks, so silence starts on a chunk edge.
const SPEECH_US = 1_280_000;
const TIMER = { enterThreshold: 0.5, exitThreshold: 0.35, hangoverMs: 700 };

async function endpointsAfterPause(pauseUs: number) {
  const secondStart = SPEECH_US + pauseUs;
  const events = await replayTones(silenceTimer(fakeVad(), TIMER), [[0, SPEECH_US], [secondStart, secondStart + SPEECH_US]], secondStart + SPEECH_US);
  return ofKind(events, "endpoint");
}

describe("silence-timer", () => {
  it("does not close a 700 ms timer on a 600 ms pause", async () => {
    const endpoints = await endpointsAfterPause(600_000);

    // Only the end of the clip closes: its last voiced chunk ends on the 32 ms grid at 3.168 s.
    expect(endpoints.map((e) => e.attrs?.segment_t1_us)).toEqual([3_168_000]);
  });

  it("closes a 700 ms timer on a 700 ms pause, in the frame that reaches it", async () => {
    const endpoints = await endpointsAfterPause(700_000);

    expect(endpoints.map((e) => [e.clip_t_us, e.attrs?.segment_t1_us])).toEqual([
      [1_960_000, 1_280_000],
      [3_960_000, 3_264_000],
    ]);
  });

  it("logs one vad probability per 512-sample chunk and resets the session per clip", async () => {
    const vad = fakeVad();

    const events = await replayTones(silenceTimer(vad, TIMER), [[0, SPEECH_US]], SPEECH_US, 0);

    expect(ofKind(events, "vad")).toHaveLength(SPEECH_US / 32_000);
    expect(vad.resets).toBe(1);
  });

  it("refuses a params row without its thresholds", () => {
    expect(() => parseSilenceTimerParams({ hangoverMs: 700 })).toThrow(/enterThreshold/);
  });
});

describe("speechGate", () => {
  it("stays open between the exit and enter thresholds but does not open there", () => {
    const gate = speechGate({ enterThreshold: 0.5, exitThreshold: 0.35 });

    gate.observe(0.4, 32_000);
    const closedAtFirst = !gate.open;
    gate.observe(0.6, 64_000);
    gate.observe(0.4, 96_000);

    expect(closedAtFirst).toBe(true);
    expect(gate.silenceUs(96_000)).toBe(0);
  });
});
