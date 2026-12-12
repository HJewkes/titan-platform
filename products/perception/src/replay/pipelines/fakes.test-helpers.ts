import { runReplay, type Emit, type ReplayEvent, type ReplayPipeline } from "@titan-design/media-replay";
import type { Vad } from "@titan-design/speech-vad";
import { RATE, syntheticClip, toneTurns } from "../fixtures.test-helpers.js";

/** Speech wherever a chunk has a loud sample: the tone of `toneTurns` peaks near 14,700. */
export function fakeVad(speechP = 0.9, quietP = 0.05): Vad & { resets: number } {
  const vad = {
    resets: 0,
    process: (frame: Int16Array) => Promise.resolve(frame.some((s) => Math.abs(s) > 1000) ? speechP : quietP),
    reset: () => {
      vad.resets += 1;
    },
  };
  return vad;
}

/** Replays tone turns (start and end in µs) through a pipeline, unpaced, with `tailUs` of silence after the clip. */
export async function replayTones(
  pipeline: (emit: Emit) => ReplayPipeline,
  spans: readonly [number, number][],
  durationUs: number,
  tailUs = 1_500_000,
): Promise<ReplayEvent[]> {
  const turns = spans.map(([t0_us, t1_us]) => ({ t0_us, t1_us, end: "complete" as const }));
  const clip = syntheticClip({ id: "gen-turns/fake", set: "gen-turns", durationUs, labels: { turns } });
  const audio = { samples: toneTurns(turns, durationUs), sampleRate: RATE };
  const run = await runReplay({ clip, tracks: { audio }, pipeline, realtime: false, tailSilenceUs: tailUs });
  return run.events;
}

export const ofKind = (events: readonly ReplayEvent[], kind: ReplayEvent["kind"]): ReplayEvent[] => events.filter((e) => e.kind === kind);
