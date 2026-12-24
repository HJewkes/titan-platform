import { once } from "node:events";
import type { Writable } from "node:stream";
import { hrtimeClock, paceFrames, pcmReadable, type Clip, type Clock, type MediaFrame, type ReplayEvent, type Sleep } from "@titan-design/media-replay";
import type { LoadTracks } from "./load.js";
import { clipMarker } from "./log.js";

interface StreamClipOptions {
  clip: Clip;
  load: LoadTracks;
  out: Writable;
  realtime: boolean;
  clock?: Clock;
  sleep?: Sleep;
}

/**
 * Writes a clip's audio, then the tail silence, as paced int16 LE mono PCM. Returns the frame
 * events (each frame's host time as it went out) behind a clip marker, so a pipeline's own log
 * can be scored against the moment each frame was handed over.
 */
export async function streamClip(options: StreamClipOptions): Promise<ReplayEvent[]> {
  const clock = options.clock ?? hrtimeClock;
  const tracks = await options.load(options.clip);
  if (!tracks.audio) throw new Error(`${options.clip.id} has no audio to stream`);
  const events: ReplayEvent[] = [clipMarker(options.clip.id, clock())];
  async function* logged(): AsyncGenerator<MediaFrame> {
    const paced = paceFrames({ audio: tracks.audio }, { realtime: options.realtime, clock, ...(options.sleep ? { sleep: options.sleep } : {}) });
    for await (const frame of paced) {
      events.push({ kind: "frame", clip_t_us: frame.t_us, host_ns: frame.host_ns.toString(), attrs: { track: "audio", index: frame.index, lateness_ns: frame.lateness_ns.toString() } });
      yield frame;
    }
  }
  for await (const chunk of pcmReadable(logged()) as AsyncIterable<Buffer>) {
    if (!options.out.write(chunk)) await once(options.out, "drain");
  }
  return events;
}
