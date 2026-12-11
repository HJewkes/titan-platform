import type { ReplayEvent } from "@titan-design/media-replay";

/**
 * A run log holds many clips in one JSONL file. Each clip's events follow a `note` event whose
 * `attrs.clip` names it; an out-of-process pipeline writes the same marker so its log scores alike.
 */
export function clipMarker(clipId: string, hostNs: bigint): ReplayEvent {
  return { kind: "note", clip_t_us: 0, host_ns: hostNs.toString(), attrs: { clip: clipId } };
}

function markedClip(event: ReplayEvent): string | undefined {
  const clip = event.kind === "note" ? event.attrs?.clip : undefined;
  return typeof clip === "string" ? clip : undefined;
}

/**
 * Groups events by the clip marker before them. Logs are concatenated, so a clip named in two logs
 * (the stream's frames and a pipeline's events) gets both, ordered by host time.
 */
export function eventsByClip(events: readonly ReplayEvent[]): Map<string, ReplayEvent[]> {
  const byClip = new Map<string, ReplayEvent[]>();
  let current: ReplayEvent[] | undefined;
  for (const event of events) {
    const clip = markedClip(event);
    if (clip !== undefined) {
      current = byClip.get(clip) ?? [];
      byClip.set(clip, current);
      continue;
    }
    if (!current) throw new Error(`event log: a ${event.kind} event comes before any clip marker (a note with attrs.clip)`);
    current.push(event);
  }
  for (const list of byClip.values()) list.sort((a, b) => compareNs(a.host_ns, b.host_ns));
  return byClip;
}

function compareNs(a: string, b: string): number {
  const diff = BigInt(a) - BigInt(b);
  return diff < 0n ? -1 : diff > 0n ? 1 : 0;
}
