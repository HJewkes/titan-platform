import { writeEventLog } from "./event-log.js";
import { hrtimeClock, paceFrames, type PaceOptions, type PaceTracks, type PacedFrame } from "./pace.js";
import type { Clip, ReplayEvent } from "./schemas.js";

export type ReplayEventKind = ReplayEvent["kind"];

/** Records a pipeline event, stamped with the host clock and the clip time of the latest frame. */
export type Emit = (kind: ReplayEventKind, attrs?: Record<string, unknown>) => void;

export interface ReplayPipeline {
  push(frame: PacedFrame): void | Promise<void>;
  flush(): void | Promise<void>;
}

export interface RunReplayOptions extends PaceOptions {
  clip: Clip;
  tracks: PaceTracks;
  /** Builds the pipeline under test; it reports what it decides through `emit`. */
  pipeline: (emit: Emit) => ReplayPipeline;
  /** Where to write the JSONL event log; omitted, the events are only returned. */
  logPath?: string;
}

export interface ReplayRun {
  clipId: string;
  events: ReplayEvent[];
}

/** Paces the tracks into the pipeline, logging one `frame` event per frame and every `emit`. */
export async function runReplay(options: RunReplayOptions): Promise<ReplayRun> {
  const clock = options.clock ?? hrtimeClock;
  const events: ReplayEvent[] = [];
  let clipTUs = 0;
  const emit: Emit = (kind, attrs) => {
    events.push({ kind, clip_t_us: clipTUs, host_ns: clock().toString(), ...(attrs ? { attrs } : {}) });
  };
  const pipeline = options.pipeline(emit);
  for await (const frame of paceFrames(options.tracks, { ...options, clock })) {
    clipTUs = frame.t_us;
    events.push(frameEvent(frame));
    await pipeline.push(frame);
  }
  await pipeline.flush();
  if (options.logPath !== undefined) await writeEventLog(options.logPath, events);
  return { clipId: options.clip.id, events };
}

function frameEvent(frame: PacedFrame): ReplayEvent {
  const attrs: Record<string, unknown> = { track: frame.kind, index: frame.index, lateness_ns: frame.lateness_ns.toString() };
  if (frame.kind === "audio" && frame.tail) attrs.tail = true;
  return { kind: "frame", clip_t_us: frame.t_us, host_ns: frame.host_ns.toString(), attrs };
}
