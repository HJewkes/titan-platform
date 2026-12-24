import { keywordScore, type Clip, type ClipScore, type ReplayEvent } from "@titan-design/media-replay";

interface PhraseRecall {
  phrase: string;
  spoken: number;
  hits: number;
}

/** Wakes on clips where no phrase was spoken: the read-speech, meeting and noise false-accept figure. */
interface NoPhraseFalseAccepts {
  clips: number;
  falseAccepts: number;
  hours: number;
  perHour: number;
  /** One-sided 95% Poisson bound, so zero in a few hours never reads as a bare 0. */
  perHourUpper95: number;
}

export interface PooledKeyword {
  spoken: number;
  hits: number;
  falseAccepts: number;
  hours: number;
  falseAcceptsPerHour: number;
  falseAcceptsPerHourUpper95: number;
  /** With the row's own phrases: unmatched wakes inside a labelled phrase the row does not listen for. */
  otherPhraseWakes?: number;
  /** One entry per phrase the row listens for, in its order; a phrase never spoken shows 0 of 0. */
  phrases: PhraseRecall[];
  noPhrase?: NoPhraseFalseAccepts;
}

interface KeywordScored {
  clip: Clip;
  score: ClipScore;
  events: readonly ReplayEvent[];
}

const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);

function poissonCdf(k: number, lambda: number): number {
  let logFactorial = 0;
  let total = 0;
  for (let i = 0; i <= k; i++) {
    if (i > 0) logFactorial += Math.log(i);
    total += Math.exp(-lambda + (i === 0 ? 0 : i * Math.log(lambda)) - logFactorial);
  }
  return total;
}

/** The rate whose chance of `k` or fewer events is 5%: 3.0 for none, the rule of three. */
export function poissonUpper95(k: number): number {
  let lo = k;
  let hi = k + 10 * Math.sqrt(k + 1) + 10;
  for (let step = 0; step < 60; step++) {
    const mid = (lo + hi) / 2;
    if (poissonCdf(k, mid) > 0.05) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

const spokenPhrases = (clip: Clip): string[] =>
  (clip.labels.events ?? []).flatMap((e) => (e.kind === "keyword" && typeof e.attrs?.phrase === "string" ? [e.attrs.phrase] : []));

/** Without the row's list, every phrase some clip labels, sorted, so a report still breaks recall down. */
const phraseList = (scored: readonly KeywordScored[], phrases: readonly string[] | undefined): string[] =>
  phrases ? [...phrases] : [...new Set(scored.flatMap((s) => spokenPhrases(s.clip)))].sort();

/** Recall of one phrase: its labels against the wakes naming it or no phrase, matched as media-replay matches them. */
function phraseRecall(phrase: string, scored: readonly KeywordScored[], windowUs: number): PhraseRecall {
  const per = scored.map((s) => {
    const labels = (s.clip.labels.events ?? []).filter((e) => e.kind === "keyword" && e.attrs?.phrase === phrase);
    const wakes = s.events.filter((e) => e.kind === "wake" && (e.attrs?.phrase === undefined || e.attrs.phrase === phrase));
    return keywordScore(labels, wakes, { windowUs, durationUs: s.clip.format.durationUs });
  });
  return { phrase, spoken: sum(per.map((k) => k.spoken)), hits: sum(per.map((k) => k.hits)) };
}

function noPhrase(scored: readonly KeywordScored[]): NoPhraseFalseAccepts | undefined {
  const quiet = scored.filter((s) => spokenPhrases(s.clip).length === 0);
  if (quiet.length === 0) return undefined;
  const falseAccepts = sum(quiet.map((s) => s.score.keyword!.falseAccepts));
  const hours = sum(quiet.map((s) => s.score.keyword!.hours));
  return { clips: quiet.length, falseAccepts, hours, perHour: falseAccepts / hours, perHourUpper95: poissonUpper95(falseAccepts) / hours };
}

/** Scores pooled over the clips that were keyword-scored; hits and per-phrase recall count only the row's phrases. */
export function poolKeyword(scored: readonly KeywordScored[], options: { phrases?: readonly string[]; windowUs: number }): PooledKeyword | undefined {
  const keyed = scored.filter((s) => s.score.keyword !== undefined);
  if (keyed.length === 0) return undefined;
  const all = keyed.map((s) => s.score.keyword!);
  const falseAccepts = sum(all.map((k) => k.falseAccepts));
  const hours = sum(all.map((k) => k.hours));
  const quiet = noPhrase(keyed);
  return {
    spoken: sum(all.map((k) => k.spoken)),
    hits: sum(all.map((k) => k.hits)),
    falseAccepts,
    hours,
    falseAcceptsPerHour: falseAccepts / hours,
    falseAcceptsPerHourUpper95: poissonUpper95(falseAccepts) / hours,
    ...(options.phrases && { otherPhraseWakes: sum(all.map((k) => k.otherPhraseWakes)) }),
    phrases: phraseList(keyed, options.phrases).map((phrase) => phraseRecall(phrase, keyed, options.windowUs)),
    ...(quiet && { noPhrase: quiet }),
  };
}
