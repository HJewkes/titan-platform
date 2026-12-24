import type { Labels, ReplayEvent } from "./schemas.js";

type LabelEvent = NonNullable<Labels["events"]>[number];

export interface KeywordScore {
  /** Labelled `keyword` events of the phrases listened for. */
  spoken: number;
  hits: number;
  falseAccepts: number;
  /** Unmatched wakes inside a labelled phrase the pipeline does not listen for ("claude" inside "hey claude"). */
  otherPhraseWakes: number;
  /** The audio rated over, so a caller can bound the rate when nothing was falsely accepted. */
  hours: number;
  falseAcceptsPerHour: number;
}

interface KeywordScoreOptions {
  windowUs: number;
  durationUs: number;
  /** The phrases the pipeline listens for; every labelled phrase when unset. */
  listensFor?: readonly string[];
}

const US_PER_HOUR = 3_600_000_000;

const phraseOf = (label: LabelEvent): string | undefined => (typeof label.attrs?.phrase === "string" ? label.attrs.phrase : undefined);

/** A wake naming no phrase (an always-listening wake) answers any label, and any wake answers a label naming none. */
const answers = (wake: ReplayEvent, label: LabelEvent): boolean => wake.attrs?.phrase === undefined || phraseOf(label) === undefined || phraseOf(label) === wake.attrs.phrase;

/**
 * A `wake` within `windowUs` of a labelled `keyword` event it answers is a hit; each label is hit at most once.
 * An unmatched wake inside a phrase the pipeline does not listen for is counted apart; every other is a false accept.
 */
export function keywordScore(labelEvents: readonly LabelEvent[], events: readonly ReplayEvent[], options: KeywordScoreOptions): KeywordScore {
  if (options.durationUs <= 0) throw new Error("durationUs must be positive to rate false accepts per hour");
  const keywords = labelEvents.filter((label) => label.kind === "keyword");
  const listened = (label: LabelEvent): boolean => {
    const phrase = phraseOf(label);
    return phrase === undefined || (options.listensFor?.includes(phrase) ?? true);
  };
  const unheard = keywords.filter(listened);
  const others = keywords.filter((label) => !listened(label));
  const spoken = unheard.length;
  const near = (wake: ReplayEvent, label: LabelEvent): boolean => Math.abs(wake.clip_t_us - label.t_us) <= options.windowUs;
  let falseAccepts = 0;
  let otherPhraseWakes = 0;
  for (const wake of events.filter((e) => e.kind === "wake")) {
    const match = unheard.findIndex((label) => answers(wake, label) && near(wake, label));
    if (match >= 0) unheard.splice(match, 1);
    else if (others.some((label) => near(wake, label))) otherPhraseWakes++;
    else falseAccepts++;
  }
  const hours = options.durationUs / US_PER_HOUR;
  return { spoken, hits: spoken - unheard.length, falseAccepts, otherPhraseWakes, hours, falseAcceptsPerHour: falseAccepts / hours };
}
