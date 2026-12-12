import type { ReplayEvent } from "@titan-design/media-replay";
import type { Vad } from "@titan-design/speech-vad";
import { describe, expect, it } from "vitest";
import { memoryLoader, RATE, syntheticClip, toneTurns } from "../fixtures.test-helpers.js";
import { replayClips } from "../run.js";
import { alwaysListening, type SpeakerGate } from "./always-listening.js";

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
