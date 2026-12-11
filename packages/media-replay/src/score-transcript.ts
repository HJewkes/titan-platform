import type { Clip, ReplayEvent } from "./schemas.js";

export interface TranscriptLatency {
  /** First `partial`, signed from the frame that carried the first labelled speech. */
  firstPartialMs?: number;
  /** Last `final`, signed from the frame that carried the end of the last turn. */
  finalMs?: number;
}

/** The host time of the last audio frame starting at or before `t_us`, i.e. the frame that carried it. */
function carryingFrameNs(events: readonly ReplayEvent[], t_us: number): bigint | undefined {
  let found: ReplayEvent | undefined;
  for (const event of events) {
    if (event.kind === "frame" && event.attrs?.track === "audio" && event.clip_t_us <= t_us) found = event;
  }
  return found ? BigInt(found.host_ns) : undefined;
}

function sinceFrameMs(events: readonly ReplayEvent[], event: ReplayEvent | undefined, t_us: number): number | undefined {
  const frameNs = carryingFrameNs(events, t_us);
  if (!event || frameNs === undefined) return undefined;
  return Number(BigInt(event.host_ns) - frameNs) / 1e6;
}

/** `undefined` without labelled turns, or when neither latency has both its event and its frame. */
export function transcriptLatency(clip: Clip, events: readonly ReplayEvent[]): TranscriptLatency | undefined {
  const turns = clip.labels.turns ?? [];
  const first = turns[0];
  const last = turns.at(-1);
  if (!first || !last) return undefined;
  const firstPartialMs = sinceFrameMs(events, events.find((e) => e.kind === "partial"), first.t0_us);
  const finalMs = sinceFrameMs(events, [...events].reverse().find((e) => e.kind === "final"), last.t1_us);
  if (firstPartialMs === undefined && finalMs === undefined) return undefined;
  return { ...(firstPartialMs === undefined ? {} : { firstPartialMs }), ...(finalMs === undefined ? {} : { finalMs }) };
}
