import type { Labels, ReplayEvent } from "./schemas.js";

type LabelEvent = NonNullable<Labels["events"]>[number];

export interface KeywordScore {
  /** Labelled `keyword` events. */
  spoken: number;
  hits: number;
  falseAccepts: number;
  /** The audio rated over, so a caller can bound the rate when nothing was falsely accepted. */
  hours: number;
  falseAcceptsPerHour: number;
}

const US_PER_HOUR = 3_600_000_000;

/**
 * A `wake` within `windowUs` of a labelled `keyword` event with the same `attrs.phrase` is a hit.
 * Each label is hit at most once; every other `wake` is a false accept.
 */
export function keywordScore(
  labelEvents: readonly LabelEvent[],
  events: readonly ReplayEvent[],
  options: { windowUs: number; durationUs: number },
): KeywordScore {
  if (options.durationUs <= 0) throw new Error("durationUs must be positive to rate false accepts per hour");
  const unheard = labelEvents.filter((label) => label.kind === "keyword");
  const spoken = unheard.length;
  let falseAccepts = 0;
  for (const wake of events.filter((e) => e.kind === "wake")) {
    const match = unheard.findIndex(
      (label) => label.attrs?.phrase === wake.attrs?.phrase && Math.abs(wake.clip_t_us - label.t_us) <= options.windowUs,
    );
    if (match < 0) falseAccepts++;
    else unheard.splice(match, 1);
  }
  const hours = options.durationUs / US_PER_HOUR;
  return { spoken, hits: spoken - unheard.length, falseAccepts, hours, falseAcceptsPerHour: falseAccepts / hours };
}
