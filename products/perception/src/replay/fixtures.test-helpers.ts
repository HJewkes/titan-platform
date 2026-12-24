import type { Clip, Clock, Labels, PaceTracks, Sleep } from "@titan-design/media-replay";
import type { LoadTracks } from "./load.js";

export const RATE = 16_000;
const HASH = "a".repeat(64);

type TurnLabel = NonNullable<Labels["turns"]>[number];

/** A tone at -10 dBFS over each turn and silence elsewhere, `durationUs` long. */
export function toneTurns(turns: readonly TurnLabel[], durationUs: number): Float32Array {
  const samples = new Float32Array((durationUs * RATE) / 1_000_000);
  for (const turn of turns) {
    const start = (turn.t0_us * RATE) / 1_000_000;
    const end = (turn.t1_us * RATE) / 1_000_000;
    for (let i = start; i < end; i++) samples[i] = 0.45 * Math.sin((2 * Math.PI * 220 * i) / RATE);
  }
  return samples;
}

export function syntheticClip(fields: { id: string; set: string; durationUs: number; labels: Labels; human?: boolean }): Clip {
  const source: Clip["source"] = fields.human
    ? { type: "public", url: "https://example.org/clip", upstreamId: fields.id, retrieved: "2026-12-01" }
    : { type: "generated", recipe: "tone", params: {}, inputs: [], tools: {} };
  return {
    id: fields.id,
    set: fields.set,
    kind: "audio",
    sha256: HASH,
    bytes: 0,
    ext: "wav",
    format: { sampleRate: RATE, channels: 1, durationUs: fields.durationUs },
    source,
    licence: { spdx: "CC0-1.0", readOn: "2026-12-01" },
    labels: fields.labels,
  };
}

/** Serves each clip's tracks from memory by id. */
export function memoryLoader(tracks: ReadonlyMap<string, PaceTracks>): LoadTracks {
  return (clip) => {
    const found = tracks.get(clip.id);
    return found ? Promise.resolve(found) : Promise.reject(new Error(`no tracks for ${clip.id}`));
  };
}

/** A clock that moves only when slept on, by exactly the requested time plus `lateNs`. */
export function fakeClock(lateNs = 0n): { clock: Clock; sleep: Sleep } {
  let now = 1_000_000_000n;
  return {
    clock: () => now,
    sleep: (ns) => {
      now += ns + lateNs;
      return Promise.resolve();
    },
  };
}
