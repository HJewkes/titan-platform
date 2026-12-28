import type { ReplayEvent } from "@titan-design/media-replay";
import type { Vad } from "@titan-design/speech-vad";
import { describe, expect, it } from "vitest";
import { memoryLoader, RATE, syntheticClip, toneTurns } from "../fixtures.test-helpers.js";
import { replayClips } from "../run.js";
import { alwaysListening, calibrates, gateReserves, loadAlwaysListening, speechSpan, type SpeakerGate } from "./always-listening.js";

const DURATION_US = 4_000_000;
const TURNS = [
  { t0_us: 300_000, t1_us: 1_300_000, end: "complete" as const },
  { t0_us: 2_200_000, t1_us: 3_200_000, end: "complete" as const },
];

/** Speech wherever a sample in the 512-sample frame is loud; records every frame it sees. */
function fakeVad(): { vad: Vad; frames: Int16Array[] } {
  const frames: Int16Array[] = [];
  const vad: Vad = {
    process: (frame) => {
      frames.push(frame);
      return Promise.resolve(frame.some((s) => Math.abs(s) > 3000) ? 0.9 : 0.05);
    },
    reset: () => undefined,
  };
  return { vad, frames };
}

async function replay(create: ReturnType<typeof alwaysListening>): Promise<ReplayEvent[]> {
  const clip = syntheticClip({ id: "gen-keyword/k01/bare", set: "gen-keyword", durationUs: DURATION_US, labels: { turns: TURNS, addressed: true } });
  return replayClips({
    clips: [clip],
    load: memoryLoader(new Map([[clip.id, { audio: { samples: toneTurns(TURNS, DURATION_US), sampleRate: RATE } }]])),
    pipeline: { create, dispose: () => Promise.resolve() },
    realtime: false,
  });
}

describe("always-listening pipeline", () => {
  it("wakes once per endpointed utterance, feeding the VAD whole 512-sample frames with no sample dropped", async () => {
    const { vad, frames } = fakeVad();

    const events = await replay(alwaysListening(() => Promise.resolve(vad), { hangoverMs: 400 }));

    expect(events.filter((e) => e.kind === "wake")).toHaveLength(2);
    expect(frames.every((f) => f.length === 512)).toBe(true);
    const fed = Int16Array.from(frames.flatMap((f) => [...f]));
    const source = toneTurns(TURNS, DURATION_US);
    expect(fed.subarray(0, source.length)).toEqual(Int16Array.from(source, (s) => Math.round(s * 32768)));
  });

  it("turns an utterance the speaker check rejects into a note carrying its score", async () => {
    const { vad } = fakeVad();
    let calls = 0;
    const gate: SpeakerGate = {
      // The first utterance matches the enrolment; the second is orthogonal to it.
      embed: () => (calls++ === 0 ? Float32Array.from([1, 0]) : Float32Array.from([0, 1])),
      enrolment: Float32Array.from([1, 0]),
      threshold: 0.6,
    };

    const events = await replay(alwaysListening(() => Promise.resolve(vad), { hangoverMs: 400 }, () => Promise.resolve(gate)));

    expect(events.filter((e) => e.kind === "wake").map((e) => e.attrs?.speaker_cos)).toEqual([1]);
    expect(events.filter((e) => e.kind === "note" && e.attrs?.mode).map((e) => e.attrs?.speaker_cos)).toEqual([0]);
  });
});

describe("calibrated speaker gate", () => {
  const calibrate = { prefixes: ["gen-keyword/k02/"], speaker: "af_heart", acceptance: 0.95 };
  const clip = (id: string, speaker: string) => syntheticClip({ id, set: "gen-keyword", durationUs: 1_000_000, labels: { speaker } });
  const VAD = { vad: "silero.onnx", vadVersion: "v6" as const, segmenter: {} };

  it("calibrates on the enrolled voice's clips under the prefixes only, not on other voices or other prompts", () => {
    const selects = calibrates(calibrate);

    expect(selects(clip("gen-keyword/k02/claude/af_heart", "af_heart"))).toBe(true);
    expect(selects(clip("gen-keyword/k02/claude/am_michael", "am_michael"))).toBe(false);
    expect(selects(clip("gen-keyword/k05/claude/af_heart", "af_heart"))).toBe(false);
  });

  it("reserves every enrolment and calibration clip, so a run scores neither", () => {
    const reserves = gateReserves({ model: "m.onnx", enrol: ["gen-keyword/k01/none/af_heart"], calibrate });

    expect(reserves?.(clip("gen-keyword/k01/none/af_heart", "af_heart"))).toBe(true);
    expect(reserves?.(clip("gen-keyword/k01/none/af_heart/pink/snr5", "af_heart"))).toBe(true);
    expect(reserves?.(clip("gen-keyword/k01/none/af_heart_2", "af_heart"))).toBe(false);
    expect(reserves?.(clip("gen-keyword/k02/coach/af_heart", "af_heart"))).toBe(true);
    expect(reserves?.(clip("gen-keyword/k05/coach/af_heart", "af_heart"))).toBe(false);
    expect(gateReserves(undefined)).toBeUndefined();
  });

  it("refuses a speaker gate with both a fixed threshold and a calibration, or with neither", () => {
    const clips = { byId: () => Promise.resolve([]), speech: () => Promise.resolve([]) };
    const load = (speaker: Record<string, unknown>) => () => loadAlwaysListening({ ...VAD, speaker: { model: "m.onnx", enrol: ["a"], ...speaker } }, "/models", clips);

    expect(load({ threshold: 0.8, calibrate })).toThrow(/not both or neither/);
    expect(load({})).toThrow(/not both or neither/);
    expect(load({ calibrate })).not.toThrow();
  });

  it("cuts a calibration clip from the pre-roll before its first turn to the end of its last", () => {
    const samples = Float32Array.from({ length: 16_000 }, (_, i) => i);

    const span = speechSpan(samples, [{ t0_us: 300_000, t1_us: 500_000 }, { t0_us: 600_000, t1_us: 800_000 }], 200_000);

    expect(span[0]).toBe(1_600);
    expect(span.length).toBe(11_200);
    expect(speechSpan(samples, [], 200_000)).toBe(samples);
  });
});
