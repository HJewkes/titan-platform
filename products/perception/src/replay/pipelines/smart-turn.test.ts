import { audioFrames, classifierDecisions, type Emit, type ReplayEvent } from "@titan-design/media-replay";
import type { TurnDetector, TurnPrediction } from "@titan-design/turn-detect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RATE, toneTurns } from "../fixtures.test-helpers.js";
import { fakeVad, ofKind, replayTones } from "./fakes.test-helpers.js";
import { parseSmartTurnParams, smartTurnPipeline, TurnAudio, type SmartTurnParams } from "./smart-turn.js";
import { processDetector } from "./smart-turn-process.js";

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
  return smartTurnPipeline({ vad: fakeVad(), detector: () => Promise.resolve(detector), waitForPredictions: true, now }, PARAMS);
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

/** A detector whose every answer waits until the test releases it. */
function heldDetector(): TurnDetector & { calls: number; release: (probability: number) => void; fail: (error: Error) => void } {
  const held: { resolve: (p: TurnPrediction) => void; reject: (e: Error) => void }[] = [];
  return {
    get calls() {
      return held.length;
    },
    predict: () => new Promise((resolve, reject) => held.push({ resolve, reject })),
    release: (probability) => held.shift()?.resolve({ probability, complete: probability > 0.5 }),
    fail: (error) => held.shift()?.reject(error),
  };
}

/** Drives the real-time pipeline frame by frame, as a paced run does, stamping each event with its frame's clip time. */
function realtimeDriver(detector: TurnDetector, spans: readonly [number, number][], durationUs: number, tailUs: number) {
  const turns = spans.map(([t0_us, t1_us]) => ({ t0_us, t1_us, end: "complete" as const }));
  const frames = audioFrames({ samples: toneTurns(turns, durationUs), sampleRate: RATE }, 20_000, tailUs)
    .map((frame, index) => ({ ...frame, index, scheduled_ns: 0n, host_ns: 0n, lateness_ns: 0n }));
  const events: ReplayEvent[] = [];
  let at = 0;
  const emit: Emit = (kind, attrs) => void events.push({ kind, clip_t_us: at, host_ns: "0", ...(attrs ? { attrs } : {}) });
  let ms = 0;
  const pipeline = smartTurnPipeline({ vad: fakeVad(), detector: () => Promise.resolve(detector), waitForPredictions: false, now: () => (ms += 60) }, PARAMS)(emit);
  let next = 0;
  const pushUntil = async (clipUs: number) => {
    for (; next < frames.length && frames[next]!.t_us < clipUs; next++) {
      at = frames[next]!.t_us;
      await pipeline.push(frames[next]!);
    }
  };
  return { events, pushUntil, flush: () => pipeline.flush() };
}

/** Lets a released answer reach the pipeline before the next frame, as a worker's message does between paced frames. */
const arrival = () => new Promise((resolve) => setImmediate(resolve));

// The 200 ms stop after the tone ending at 1.28 s is reached in the frame from 1.44 s.
const ASKED_AT_US = 1_440_000;

describe("smart-turn in real time", () => {
  afterEach(() => void vi.useRealTimers());

  it("fails the flush once a model process that never answers has had its time", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const silent = { postMessage: () => undefined, onMessage: () => undefined, onError: () => undefined, onExit: () => undefined };
    const run = realtimeDriver(processDetector(silent), [[0, 1_280_000]], 1_280_000, 300_000);
    await run.pushUntil(1_580_000);

    const flushed = expect(run.flush()).rejects.toThrow(/no answer within 30000 ms/);
    await vi.advanceTimersByTimeAsync(30_000);

    await flushed;
  });

  // Catches a push that awaits the prediction: it would never return while the answer is held.
  it("keeps scoring frames while a prediction is pending, then closes at the first frame after the answer", async () => {
    const detector = heldDetector();
    const run = realtimeDriver(detector, [[0, 1_280_000]], 1_280_000, 1_500_000);

    const pushed = run.pushUntil(2_000_000).then(() => "returned");
    const whilePending = await Promise.race([pushed, new Promise((resolve) => setTimeout(() => resolve("blocked"), 200))]);
    const vadAfterAsk = run.events.filter((e) => e.kind === "vad" && e.clip_t_us > ASKED_AT_US).length;
    detector.release(0.9);
    await arrival();
    await pushed;
    await run.pushUntil(2_100_000);

    expect([whilePending, vadAfterAsk]).toEqual(["returned", 17]);
    expect(endpoints(run.events)).toEqual([[2_000_000, "model"]]);
  });

  // Catches dropping the staleness check: the held "complete" would close the turn mid-sentence at 1.8 s.
  it("discards an answer that arrives after speech resumed and asks again at the next pause", async () => {
    const detector = heldDetector();
    const run = realtimeDriver(detector, [[0, 1_280_000], [1_600_000, 2_880_000]], 2_880_000, 1_500_000);

    await run.pushUntil(1_800_000);
    detector.release(0.9);
    await arrival();
    await run.pushUntil(3_200_000);
    detector.release(0.8);
    await arrival();
    await run.pushUntil(3_300_000);

    expect(endpoints(run.events)).toEqual([[3_200_000, "model"]]);
    expect(ofKind(run.events, "note").map((e) => [e.clip_t_us, e.attrs?.discarded])).toEqual([[1_800_000, true], [3_200_000, undefined]]);
  });

  // Catches a discarded note that keeps a boolean `complete`: the scorer would read it as the clip's last decision.
  it("leaves a discarded answer out of the classifier decisions the scorer reads", async () => {
    const detector = heldDetector();
    const run = realtimeDriver(detector, [[0, 1_280_000], [1_600_000, 2_880_000]], 2_880_000, 0);

    await run.pushUntil(1_800_000);
    detector.release(0.9);
    await arrival();
    await run.pushUntil(3_000_000);
    await run.flush();

    expect(classifierDecisions(run.events)).toEqual([]);
    expect(ofKind(run.events, "note").map((e) => e.attrs?.discarded_complete)).toEqual([true]);
  });

  // Catches holding the fallback back while a prediction is pending: no endpoint would come before the answer.
  it("closes at the 3.0 s fallback on time while the prediction is still pending", async () => {
    const detector = heldDetector();
    const run = realtimeDriver(detector, [[0, 1_280_000]], 1_280_000, 4_000_000);

    await run.pushUntil(5_280_000);
    detector.release(0.9);
    await arrival();
    await run.flush();

    expect(endpoints(run.events)).toEqual([[4_260_000, "fallback"]]);
    expect(ofKind(run.events, "note").map((e) => e.attrs?.discarded)).toEqual([true]);
  });

  // Catches a flush that does not wait: the note would land after the clip ended, or never.
  it("flush waits for the pending answer and emits nothing afterwards", async () => {
    const answer = { probability: 0.9, complete: true };
    const detector: TurnDetector = { predict: () => new Promise((resolve) => setTimeout(() => resolve(answer), 20)) };
    const run = realtimeDriver(detector, [[0, 1_280_000]], 1_280_000, 300_000);

    await run.pushUntil(1_580_000);
    await run.flush();
    const atFlush = run.events.length;
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(endpoints(run.events)).toEqual([[1_560_000, "model"]]);
    expect(run.events.length).toBe(atFlush);
  });

  // Catches a swallowed failure: the run would score a clip whose model never answered.
  it("fails the flush with the pending prediction's error, leaving no unhandled rejection", async () => {
    const detector = heldDetector();
    const run = realtimeDriver(detector, [[0, 1_280_000]], 1_280_000, 300_000);

    await run.pushUntil(1_580_000);
    detector.fail(new Error("worker exited"));
    await arrival();

    await expect(run.flush()).rejects.toThrow("worker exited");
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
