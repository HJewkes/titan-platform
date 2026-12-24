import { hrtimeClock, runReplay, type Clip, type Clock, type ReplayEvent, type Sleep } from "@titan-design/media-replay";
import type { LoadTracks } from "./load.js";
import { clipMarker } from "./log.js";
import type { LoadedPipeline } from "./pipelines/index.js";

interface ReplayClipsOptions {
  clips: readonly Clip[];
  load: LoadTracks;
  pipeline: LoadedPipeline;
  realtime: boolean;
  /** Silence appended after each clip; media-replay's 1.5 s when unset. */
  tailSilenceUs?: number;
  clock?: Clock;
  sleep?: Sleep;
  /** Called after each clip, for progress lines. */
  onClip?: (clip: Clip, events: readonly ReplayEvent[]) => void;
}

/** Replays each clip in turn through a fresh pipeline instance; one log, each clip behind its marker. */
export async function replayClips(options: ReplayClipsOptions): Promise<ReplayEvent[]> {
  const clock = options.clock ?? hrtimeClock;
  const log: ReplayEvent[] = [];
  for (const clip of options.clips) {
    const run = await runReplay({
      clip,
      tracks: await options.load(clip),
      pipeline: options.pipeline.create,
      realtime: options.realtime,
      ...(options.tailSilenceUs === undefined ? {} : { tailSilenceUs: options.tailSilenceUs }),
      clock,
      ...(options.sleep ? { sleep: options.sleep } : {}),
    });
    log.push(clipMarker(clip.id, clock()), ...run.events);
    options.onClip?.(clip, run.events);
  }
  return log;
}
