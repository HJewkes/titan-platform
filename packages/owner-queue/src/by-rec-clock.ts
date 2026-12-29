/**
 * How long the owner has been silent on each question, counting only time that was observed. Silence is evidence only
 * while something was looking: an outage, a run of incomplete passes or a spell switched off says nothing about the
 * owner, so any of them starts every wait again.
 */
import { z } from "zod";

/** One late or missed pass is ordinary jitter; a longer gap is time nobody watched. */
const MAX_GAP_INTERVALS = 2;

const instant = z.iso.datetime({ offset: true });
const silenceRecordSchema = z.strictObject({ lastPass: instant, since: z.record(z.string(), instant) });

/** `lastPass` is the last complete pass; `since` is when each question it showed began its unbroken silence. */
export type SilenceRecord = z.output<typeof silenceRecordSchema>;

/** One complete pass over the owner's queue. A pass with a gap, or one in mode `off`, must not reach the clock. */
export interface SilencePass {
  at: Date;
  /** Every question in front of the owner in this pass, by item id. */
  shown: readonly string[];
  /** When each restored item last came back, from `readRestores`. */
  restores: ReadonlyMap<string, string>;
  /** The time between two scheduled passes. */
  intervalMs: number;
}

/** The start times that still count; none when the record is unreadable, from the future or too old. */
function carriedSince(record: unknown, { at, intervalMs }: SilencePass): ReadonlyMap<string, string> {
  const parsed = silenceRecordSchema.safeParse(record);
  if (!parsed.success) return new Map();
  const { lastPass, since } = parsed.data;
  const gap = at.getTime() - Date.parse(lastPass);
  if (!(gap >= 0 && gap <= MAX_GAP_INTERVALS * intervalMs)) return new Map();
  return new Map(Object.entries(since).filter(([, start]) => Date.parse(start) <= Date.parse(lastPass)));
}

/**
 * The record after one complete pass. A question keeps its start only when the previous complete pass was recent and
 * also showed it, and no restore came since that start; otherwise its silence begins at this pass. `record` is what the
 * last call returned, as read back from storage: pass `undefined` when there is none or it could not be read.
 */
export function observeSilence(record: unknown, pass: SilencePass): SilenceRecord {
  const { at, shown, restores, intervalMs } = pass;
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) throw new RangeError(`intervalMs must be a positive number, not ${intervalMs}`);
  const now = at.toISOString();
  const carried = carriedSince(record, pass);
  const startOf = (id: string): string => {
    const start = carried.get(id);
    const restored = restores.get(id);
    if (start === undefined) return now;
    return restored === undefined || Date.parse(restored) < Date.parse(start) ? start : now;
  };
  return { lastPass: now, since: Object.fromEntries(shown.map((id) => [id, startOf(id)])) };
}
