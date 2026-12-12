import type { TurnDetector } from "@titan-design/turn-detect";
import { describe, expect, it } from "vitest";
import { fakeVad, ofKind, replayTones } from "./fakes.test-helpers.js";
import { parseSmartTurnParams, smartTurnPipeline, TurnAudio, type SmartTurnParams } from "./smart-turn.js";

const PARAMS: SmartTurnParams = { enterThreshold: 0.5, exitThreshold: 0.35, stopMs: 200, fallbackMs: 3000, preRollMs: 500, threshold: 0.5 };

/** Answers in order, repeating the last; records how many samples each call was given. */
function fakeDetector(answers: readonly number[]): TurnDetector & { inputs: number[] } {
  const inputs: number[] = [];
  return {
    inputs,
    predict: (samples) => {
      const probability = answers[Math.min(inputs.length, answers.length - 1)]!;
      inputs.push(samples.length);
      return Promise.resolve({ probability, complete: probability > 0.5 });
    },
  };
}

function pipelineWith(detector: TurnDetector) {
  let ms = 0;
  const now = () => (ms += 60);
  return smartTurnPipeline({ vad: fakeVad(), detector: () => Promise.resolve(detector), now }, PARAMS);
}

const endpoints = (events: Awaited<ReturnType<typeof replayTones>>) => ofKind(events, "endpoint").map((e) => [e.clip_t_us, e.attrs?.reason]);

describe("smart-turn", () => {
  it("closes at 3.0 s of silence when the model always says incomplete", async () => {
    const detector = fakeDetector([0.1]);

    const events = await replayTones(pipelineWith(detector), [[0, 1_280_000]], 1_280_000, 4_000_000);

    expect(endpoints(events)).toEqual([[4_260_000, "fallback"]]);
    expect(detector.inputs).toHaveLength(1);
  });

  it("closes at the 200 ms stop when the model says complete, noting probability and inference time", async () => {
    const events = await replayTones(pipelineWith(fakeDetector([0.8])), [[0, 1_280_000]], 1_280_000);

    expect(endpoints(events)).toEqual([[1_460_000, "model"]]);
    expect(ofKind(events, "note").map((e) => e.attrs)).toEqual([{ model: "smart-turn", probability: 0.8, complete: true, inference_ms: 60 }]);
  });

  it("waits through an incomplete pause and asks again at the next one", async () => {
    const detector = fakeDetector([0.2, 0.9]);

    const events = await replayTones(pipelineWith(detector), [[0, 1_280_000], [1_920_000, 3_200_000]], 3_200_000);

    expect(endpoints(events)).toEqual([[3_380_000, "model"]]);
    expect(detector.inputs).toHaveLength(2);
  });

  it("gives the model the turn from its pre-roll to the stop", async () => {
    const detector = fakeDetector([0.9]);

    await replayTones(pipelineWith(detector), [[1_000_000, 2_280_000]], 2_280_000);

    // The gate opens on the chunk from 0.992 s, so with 500 ms of pre-roll the turn starts at 0.492 s. The last voiced
    // chunk ends at 2.304 s, so the 200 ms stop is reached in the frame ending at 2.52 s.
    expect(detector.inputs).toEqual([(2_520_000 - 492_000) * 0.016]);
  });

  it("refuses a params row without its fallback", () => {
    expect(() => parseSmartTurnParams({ ...PARAMS, fallbackMs: undefined })).toThrow(/fallbackMs/);
  });
});

describe("TurnAudio", () => {
  it("keeps only the last 8 s window, ending with the newest frame", () => {
    const audio = new TurnAudio();
    for (let i = 0; i < 450; i++) audio.append(new Float32Array(320).fill(i));

    const window = audio.since(0);

    expect([window.length, window[0], window.at(-1)]).toEqual([128_000, 50, 449]);
  });
});
