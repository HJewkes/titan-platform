/** Below this many spoken words a script's rates are too coarse to judge: its rows report but never warn. */
declare const MIN_REGISTER_WORDS = 150;
/** A script's spoken text, parsed the way the research harness parses a corpus file. */
interface SpokenText {
    text: string;
    words: string[];
    sentences: string[];
    /** Captions with under 2 sentence ends per 100 words carry too little punctuation to read. */
    punctuated: boolean;
}
/** Joins beats' spoken lines after reducing TTS markup (`[word](/phonemes/)` to `word`), then parses them. */
declare function spokenText(spoken: readonly string[]): SpokenText;
/** One detector match: where it starts in the text and what it matched. */
interface TextSpan {
    index: number;
    text: string;
}
/** The number mentions the `numbers` rows count, in order. */
declare const numberSpans: (text: string) => TextSpan[];
/** The lists of three the `triads` row counts, in order. */
declare const triadSpans: (text: string) => TextSpan[];
/** The over-represented phrases the `phrases` row counts, in order. */
declare const phraseSpans: (text: string) => TextSpan[];
declare const DEVICE_PATTERNS: {
    readonly "colon-reveals": RegExp;
    readonly "not-x-tails": RegExp;
    readonly semicolons: RegExp;
    readonly lets: RegExp;
    readonly "neg-synthetic": RegExp;
};
/** The style devices a rewrite must not add, each a register row with a cap and no floor. */
type DeviceMetric = keyof typeof DEVICE_PATTERNS;
declare const DEVICE_METRICS: readonly DeviceMetric[];
/** The matches of one device row, in order; their count is the row's count for the same text. */
declare const deviceSpans: (metric: DeviceMetric, text: string) => TextSpan[];
declare const sentenceLengths: (s: SpokenText) => number[];
declare const REGISTER_METRICS: readonly ["numbers", "second-person", "we", "sentence-mean", "sentence-cv", "contractions", "triads", "colon-reveals", "not-x-tails", "semicolons", "lets", "phrases", "neg-synthetic", "downtoners"];
type RegisterMetric = (typeof REGISTER_METRICS)[number];
/** Each metric's value on a parsed script; undefined when the text cannot carry it. */
declare const REGISTER_MEASURES: Record<RegisterMetric, (s: SpokenText) => number | undefined>;
interface Band {
    min?: number;
    max: number;
}
/**
 * Human-creator explainer scripts, per script, P25 to P90 (TP-3765 synthesis; `phrases` from TP-4305's measure on the
 * same scripts). Rates are per 1k words except the sentence shape and "not-x-tails", which counts per script. Devices
 * the research caps without a floor (triads, colon reveals, tails, semicolons, let's, phrases) have no min, so a
 * script is never told to add one. `neg-synthetic` and `downtoners` cap at the human-punct P90 of TP-4306's corpus.
 */
declare const REGISTER_BANDS: Record<RegisterMetric, Band>;

/**
 * Local burstiness: the mean step between neighbouring sentence lengths, over the mean sentence length. Undefined on
 * unpunctuated text and under 3 sentences. Machine text runs flatter, so low is the tell (TP-4662 S0).
 */
declare function adjacentDelta(s: SpokenText): number | undefined;
/** The writing check's rows: the register rows plus those that measure a script without warning the L0 register check. */
declare const WRITING_METRICS: readonly ["numbers", "second-person", "we", "sentence-mean", "sentence-cv", "contractions", "triads", "colon-reveals", "not-x-tails", "semicolons", "lets", "phrases", "neg-synthetic", "downtoners", "adjacent-delta"];
type WritingMetric = (typeof WRITING_METRICS)[number];
declare const WRITING_MEASURES: Record<WritingMetric, (s: SpokenText) => number | undefined>;
/** Rows where only the low side is a tell. Their `max` is the measure's own ceiling, so it never flags. */
declare const FLOOR_ONLY_METRICS: ReadonlySet<WritingMetric>;
/**
 * `adjacent-delta`'s floor is the human-creator per-script P25 (0.5548), the method behind the register bands and fitted
 * without held-out text. Its ceiling is 2n/(n-1) at n = 3 sentences, the highest the measure can reach.
 */
declare const WRITING_BANDS: Record<WritingMetric, Band>;

export { type Band, DEVICE_METRICS, type DeviceMetric, FLOOR_ONLY_METRICS, MIN_REGISTER_WORDS, REGISTER_BANDS, REGISTER_MEASURES, REGISTER_METRICS, type RegisterMetric, type SpokenText, type TextSpan, WRITING_BANDS, WRITING_MEASURES, WRITING_METRICS, type WritingMetric, adjacentDelta, deviceSpans, numberSpans, phraseSpans, sentenceLengths, spokenText, triadSpans };
