import * as node_url from 'node:url';
import { z } from 'zod';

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

/** The status rule's cut-offs. They are data in `genres/narration/writing-check.json`; `rowStatus` only applies them. */
declare const StatusThresholdsSchema: z.ZodObject<{
    dropAucUpper: z.ZodNumber;
    dropFpr: z.ZodNumber;
    gateAucLower: z.ZodNumber;
    gateFprUpper: z.ZodNumber;
    gateFprPoint: z.ZodNumber;
    gatePrecision: z.ZodNumber;
    gateMinNeg: z.ZodNumber;
    gateMinPos: z.ZodNumber;
    warnAucLower: z.ZodNumber;
    warnFprPoint: z.ZodNumber;
}, z.core.$strict>;
type StatusThresholds = z.infer<typeof StatusThresholdsSchema>;
type WritingStatus = "drop" | "gate" | "warning" | "report-only";
interface AucContrast {
    lo: number;
    hi: number;
    nPos: number;
}
interface SpanPrecision {
    correct: number;
    labelled: number;
}
/** A row's held-out numbers in one length bucket. A contrast or FPR the bucket cannot measure is absent. */
interface RowMetrics {
    oursNew?: AucContrast | undefined;
    aiOther?: AucContrast | undefined;
    fpr?: {
        n: number;
        point: number;
        upper: number;
    } | undefined;
    precision?: SpanPrecision | undefined;
}
interface RowStatus {
    status: WritingStatus;
    why: string;
    gateMisses: string[];
}
/**
 * The TP-4662 status rule, evaluated in order: drop, gate, warning, report-only. Returns the first rule that decided the
 * row, with the gate conditions it failed so a report can say why a near miss stayed a warning.
 */
declare function rowStatus(m: RowMetrics, t: StatusThresholds): RowStatus;

declare const SEVERITY: z.ZodEnum<{
    error: "error";
    "report-only": "report-only";
    warning: "warning";
}>;
type GateSeverity = z.infer<typeof SEVERITY>;
declare const WritingGatePolicySchema: z.ZodObject<{
    schema: z.ZodLiteral<"writing-gate/v1">;
    note: z.ZodString;
    minWords: z.ZodNumber;
    longWords: z.ZodNumber;
    "sentence-cap": z.ZodObject<{
        plainMax: z.ZodNumber;
        vettedMax: z.ZodNumber;
        evidence: z.ZodString;
    }, z.core.$strip>;
    gate: z.ZodObject<{
        "short-register": z.ZodObject<{
            severity: z.ZodEnum<{
                error: "error";
                "report-only": "report-only";
                warning: "warning";
            }>;
            evidence: z.ZodString;
            meanBelow: z.ZodNumber;
            longShareBelow: z.ZodNumber;
        }, z.core.$strip>;
        "sentence-mean": z.ZodObject<{
            severity: z.ZodEnum<{
                error: "error";
                "report-only": "report-only";
                warning: "warning";
            }>;
            evidence: z.ZodString;
            floor: z.ZodNumber;
        }, z.core.$strip>;
        "long-share": z.ZodObject<{
            severity: z.ZodEnum<{
                error: "error";
                "report-only": "report-only";
                warning: "warning";
            }>;
            evidence: z.ZodString;
            floor: z.ZodNumber;
            minWords: z.ZodNumber;
        }, z.core.$strip>;
        "first-person": z.ZodObject<{
            severity: z.ZodEnum<{
                error: "error";
                "report-only": "report-only";
                warning: "warning";
            }>;
            evidence: z.ZodString;
        }, z.core.$strip>;
        "beat-length-cv": z.ZodObject<{
            severity: z.ZodEnum<{
                error: "error";
                "report-only": "report-only";
                warning: "warning";
            }>;
            evidence: z.ZodString;
        }, z.core.$strip>;
    }, z.core.$strip>;
    hallmarks: z.ZodObject<{
        "naming-refrain": z.ZodObject<{
            severity: z.ZodEnum<{
                error: "error";
                "report-only": "report-only";
                warning: "warning";
            }>;
            evidence: z.ZodString;
            warnAt: z.ZodNumber;
            errorAt: z.ZodNumber;
            maxWords: z.ZodNumber;
        }, z.core.$strip>;
        "frame-refrain": z.ZodObject<{
            severity: z.ZodEnum<{
                error: "error";
                "report-only": "report-only";
                warning: "warning";
            }>;
            evidence: z.ZodString;
            max: z.ZodNumber;
            frameWords: z.ZodNumber;
        }, z.core.$strip>;
        "staccato-run": z.ZodObject<{
            severity: z.ZodEnum<{
                error: "error";
                "report-only": "report-only";
                warning: "warning";
            }>;
            evidence: z.ZodString;
            max: z.ZodNumber;
            maxWords: z.ZodNumber;
            runLength: z.ZodNumber;
        }, z.core.$strip>;
        "colon-tricolon": z.ZodObject<{
            severity: z.ZodEnum<{
                error: "error";
                "report-only": "report-only";
                warning: "warning";
            }>;
            evidence: z.ZodString;
            max: z.ZodNumber;
        }, z.core.$strip>;
        teaser: z.ZodObject<{
            severity: z.ZodEnum<{
                error: "error";
                "report-only": "report-only";
                warning: "warning";
            }>;
            evidence: z.ZodString;
            max: z.ZodNumber;
        }, z.core.$strip>;
        "parallel-recap": z.ZodObject<{
            severity: z.ZodEnum<{
                error: "error";
                "report-only": "report-only";
                warning: "warning";
            }>;
            evidence: z.ZodString;
            max: z.ZodNumber;
            run: z.ZodNumber;
            maxWords: z.ZodNumber;
        }, z.core.$strip>;
        "label-first": z.ZodObject<{
            severity: z.ZodEnum<{
                error: "error";
                "report-only": "report-only";
                warning: "warning";
            }>;
            evidence: z.ZodString;
            max: z.ZodNumber;
            maxWords: z.ZodNumber;
        }, z.core.$strip>;
        "named-before-defined": z.ZodObject<{
            severity: z.ZodEnum<{
                error: "error";
                "report-only": "report-only";
                warning: "warning";
            }>;
            evidence: z.ZodString;
            max: z.ZodNumber;
        }, z.core.$strip>;
        "motivated-before-named": z.ZodObject<{
            severity: z.ZodEnum<{
                error: "error";
                "report-only": "report-only";
                warning: "warning";
            }>;
            evidence: z.ZodString;
            max: z.ZodNumber;
            minS: z.ZodNumber;
        }, z.core.$strip>;
    }, z.core.$strip>;
    overrides: z.ZodObject<{
        "writing-check": z.ZodRecord<z.ZodString, z.ZodEnum<{
            drop: "drop";
            gate: "gate";
            "report-only": "report-only";
            warning: "warning";
        }>>;
        l0: z.ZodRecord<z.ZodString, z.ZodLiteral<"report-only">>;
    }, z.core.$strip>;
}, z.core.$strip>;
type WritingGatePolicy = z.infer<typeof WritingGatePolicySchema>;
declare const parseWritingGatePolicy: (text: string) => WritingGatePolicy;
/** The shipped writing gate: each row's threshold, severity and evidence. */
declare const WRITING_GATE_FILE: node_url.URL;
/** `WRITING_GATE_FILE`, read once: the owner changes a row's threshold or severity there, never in code. */
declare const writingGatePolicy: () => WritingGatePolicy;
/** Replaces the shipped policy until called with undefined, so a test can pin thresholds a recalibration would move. */
declare function overrideWritingGatePolicy(next: WritingGatePolicy | undefined): void;
/** L0 rows the owner made report-only: they keep their value and never fail. */
declare const reportOnlyL0Row: (checkId: string) => boolean;

/** One gate or hallmark row of the writing gate. A null value is one the text cannot carry (no sentence ends). */
interface GateRow {
    id: string;
    value: number | null;
    threshold: number;
    severity: GateSeverity;
    pass: boolean;
    beats: string[];
    /** The sentences a failing hallmark row matched, at most `MAX_SPANS`; empty for a whole-script row. */
    spans: GateSpan[];
}
/** One quoted sentence and the beat it sits in. */
interface GateSpan {
    beat: string;
    text: string;
}
interface GateBeat {
    id: string;
    spoken: string;
}
/** The writing gate rows `eval writing` reports, thresholds and severities from `genres/narration/writing-gate.json`. */
declare function writingGateRows(beats: readonly GateBeat[], policy?: WritingGatePolicy): GateRow[];
/** A capped row: it fails past `max` at the policy's severity, and a report-only row never fails. */
declare function cappedRow(id: string, value: number, cap: {
    severity: GateSeverity;
    max: number;
}, beats: readonly string[], spans?: readonly GateSpan[]): GateRow;

/** One spoken sentence with the beat and chapter it sits in. */
interface HallmarkSentence {
    beat: string;
    chapter: string;
    text: string;
    words: number;
}

/** A beat as the hallmark detectors read it; chapter and declared terms are optional, so plain text can be scored too. */
interface HallmarkBeat {
    id: string;
    spoken: string;
    chapter?: string;
    new_terms?: readonly string[];
}
/** Every spoken sentence in script order, with its word count as the register rows count it. */
declare function hallmarkSentences(beats: readonly HallmarkBeat[]): HallmarkSentence[];
/** One sentence a sentence-level hallmark row flags, with the beat that speaks it. */
interface HallmarkHit {
    beat: string;
    text: string;
    row: string;
}
/** Every sentence the naming-refrain, teaser, label-first and colon-tricolon rows flag, in script order. */
declare function hallmarkHits(beats: readonly HallmarkBeat[], policy?: WritingGatePolicy): HallmarkHit[];
/** A short sentence whose main clause names a thing: "That is called X.", "We call this X.", "That gas is the rise." */
declare const isNamingRefrain: (s: HallmarkSentence, maxWords: number) => boolean;
/**
 * The hallmark rows that read spoken text only, so plain text with no beats or terms can carry them. Under the
 * policy's minimum words they report only, as the gate rows do.
 */
declare function textHallmarkRows(beats: readonly HallmarkBeat[], policy?: WritingGatePolicy): GateRow[];

/** The shipped calibration table, written by `calibrateWriting`. */
declare const WRITING_CHECK_FILE: node_url.URL;
declare const StatusTableSchema: z.ZodObject<{
    meta: z.ZodObject<{
        buckets: z.ZodArray<z.ZodObject<{
            name: z.ZodString;
            lo: z.ZodNumber;
            hi: z.ZodNullable<z.ZodNumber>;
        }, z.core.$strip>>;
    }, z.core.$strip>;
    statusByBucket: z.ZodRecord<z.ZodString, z.ZodRecord<z.ZodString, z.ZodEnum<{
        drop: "drop";
        gate: "gate";
        "report-only": "report-only";
        warning: "warning";
    }>>>;
}, z.core.$strip>;
type StatusTable = z.infer<typeof StatusTableSchema>;
/**
 * Replaces the shipped table until called with undefined. A test of the rewrite's mechanics pins the statuses its
 * fixtures assume, so a recalibration of the shipped file does not change which rows they fail.
 */
declare function overrideStatusTable(next: StatusTable | undefined): void;
/** Rows that say something about human-ness at this length: a gate or a warning. */
declare const humanSignalRowsAt: (words: number) => Set<string>;
/** Rows reported against their band but never warned on at this length: report-only or dropped. */
declare const reportedOnlyRowsAt: (words: number) => Set<string>;

/** Scripts are scored in their own length bucket; `full` is whole texts of any scorable length. */
declare const WRITING_BUCKETS: readonly [{
    readonly name: "150-299";
    readonly lo: 150;
    readonly hi: 299;
    readonly mid: 225;
}, {
    readonly name: "300-599";
    readonly lo: 300;
    readonly hi: 599;
    readonly mid: 450;
}, {
    readonly name: "600-1199";
    readonly lo: 600;
    readonly hi: 1199;
    readonly mid: 900;
}, {
    readonly name: "1200+";
    readonly lo: 1200;
    readonly hi: number;
    readonly mid: 1500;
}, {
    readonly name: "full";
    readonly lo: 150;
    readonly hi: number;
    readonly mid: number;
}];
type Bucket = (typeof WRITING_BUCKETS)[number];
type BucketName = Bucket["name"];
type AiGroup = "ours-new" | "ai-other" | "ours" | "ours-new-native";
/** One corpus text: only ids, labels and whitespace tokens, so nothing here can carry text into the output by accident. */
interface CorpusDoc {
    id: string;
    label: "human" | "ai-other" | "ours" | "ours-new";
    set: string;
    cluster: string;
    tokens: readonly string[];
}
/** `n` counts windows, which are not independent; `clusters` counts what the bootstrap resamples. */
interface RateCell {
    k: number;
    n: number;
    clusters: number;
    point: number | null;
    wilson: readonly [number, number];
}
interface AucCell extends AucContrast {
    auc: number;
    nNeg: number;
    clustersPos: number;
    clustersNeg: number;
}
interface GroupCell {
    tpr: RateCell;
    texts: number;
    auc_heldout: AucCell | null;
    auc_all_human: AucCell | null;
}
type RowCell = {
    fpr_heldout: RateCell & {
        texts: number;
        clusterCI: readonly number[] | null;
    };
    fpr_creator: RateCell;
    fpr_auto: RateCell;
    fpr_all_human: RateCell;
} & Record<AiGroup, GroupCell>;
interface WritingCheckInput {
    docs: readonly CorpusDoc[];
    thresholds: StatusThresholds;
    precision: Readonly<Record<string, SpanPrecision>>;
    manifestSha256: string;
    sourceSha: string;
}
type WritingCheck = ReturnType<typeof calibrateWriting>;
/** Reads writing-check JSON. The file is generated by `calibrateWriting`, so this checks its kind, not every cell. */
declare const parseWritingCheck: (raw: string) => WritingCheck;
/** The derived metrics and per-bucket statuses. Numbers and ids of metrics only: no corpus text, span or path reaches the result. */
declare function calibrateWriting(input: WritingCheckInput): {
    schema: string;
    provisional: boolean;
    meta: {
        sourceFile: string;
        sourceSha: string;
        manifestSha256: string;
        seed: number;
        foldSeed: number;
        resamples: number;
        primaryBucket: "full" | "150-299" | "300-599" | "600-1199" | "1200+";
        thresholds: {
            dropAucUpper: number;
            dropFpr: number;
            gateAucLower: number;
            gateFprUpper: number;
            gateFprPoint: number;
            gatePrecision: number;
            gateMinNeg: number;
            gateMinPos: number;
            warnAucLower: number;
            warnFprPoint: number;
        };
        quantileGrid: readonly number[];
        buckets: {
            name: "full" | "150-299" | "300-599" | "600-1199" | "1200+";
            lo: 150 | 300 | 600 | 1200;
            hi: number | null;
            mid: number | null;
        }[];
        docs: number;
        windowsByBucketLabel: Record<string, number>;
        countsNote: string;
    };
    rows: Record<"colon-reveals" | "not-x-tails" | "semicolons" | "lets" | "neg-synthetic" | "numbers" | "second-person" | "we" | "sentence-mean" | "sentence-cv" | "contractions" | "triads" | "phrases" | "downtoners" | "adjacent-delta", Record<"full" | "150-299" | "300-599" | "600-1199" | "1200+", RowCell>>;
    status: Record<"colon-reveals" | "not-x-tails" | "semicolons" | "lets" | "neg-synthetic" | "numbers" | "second-person" | "we" | "sentence-mean" | "sentence-cv" | "contractions" | "triads" | "phrases" | "downtoners" | "adjacent-delta", RowStatus>;
    statusByBucket: Record<"colon-reveals" | "not-x-tails" | "semicolons" | "lets" | "neg-synthetic" | "numbers" | "second-person" | "we" | "sentence-mean" | "sentence-cv" | "contractions" | "triads" | "phrases" | "downtoners" | "adjacent-delta", Record<"full" | "150-299" | "300-599" | "600-1199" | "1200+", WritingStatus>>;
    statusDetail: Record<"colon-reveals" | "not-x-tails" | "semicolons" | "lets" | "neg-synthetic" | "numbers" | "second-person" | "we" | "sentence-mean" | "sentence-cv" | "contractions" | "triads" | "phrases" | "downtoners" | "adjacent-delta", Record<"full" | "150-299" | "300-599" | "600-1199" | "1200+", RowStatus>>;
    refit5foldByChannel: Record<"colon-reveals" | "not-x-tails" | "semicolons" | "lets" | "neg-synthetic" | "numbers" | "second-person" | "we" | "sentence-mean" | "sentence-cv" | "contractions" | "triads" | "phrases" | "downtoners" | "adjacent-delta", {
        k: number;
        n: number;
        point: null;
        wilson: number[];
        clusterCI: null;
        windowsPerFold: number;
    } | {
        k: number;
        n: number;
        point: number;
        wilson: number[];
        clusterCI: readonly number[];
        windowsPerFold: number;
    }>;
    band10pct: Record<"colon-reveals" | "not-x-tails" | "semicolons" | "lets" | "neg-synthetic" | "numbers" | "second-person" | "we" | "sentence-mean" | "sentence-cv" | "contractions" | "triads" | "phrases" | "downtoners" | "adjacent-delta", {
        lo: number | null;
        hi: number | null;
        trainN: number;
        heldoutK: number;
        heldoutN: number;
        heldoutFpr: number | null;
    } | null>;
    humanQuantiles: Record<"colon-reveals" | "not-x-tails" | "semicolons" | "lets" | "neg-synthetic" | "numbers" | "second-person" | "we" | "sentence-mean" | "sentence-cv" | "contractions" | "triads" | "phrases" | "downtoners" | "adjacent-delta", Record<"full" | "150-299" | "300-599" | "600-1199" | "1200+", {
        n: number;
        clusters: number;
        values: number[] | null;
    }>>;
    precision: {
        [k: string]: {
            correct: number;
            labelled: number;
        };
    };
};
/** Pretty JSON at 6 decimals; a platform's last-bit float noise must not churn the committed file. */
declare const formatWritingCheck: (check: WritingCheck) => string;

type WritingDimension = "AI-isms" | "rhythm" | "specificity" | "register";
interface WritingBeat {
    id: string;
    spoken: string;
}
interface WritingSpan {
    beat: string;
    text: string;
}
/**
 * Where the value sits among held-out human windows at this length. The table holds flag rates, not quantiles, so a capped
 * row gets only the side of its band edge (the edge is the 1 - FPR percentile) and a two-sided row gets its flag rate.
 */
interface HumanStanding {
    flaggedShare: number;
    windows: number;
    /** Share of held-out human windows at or below this value, in percent; null when the script has no value. */
    percentile: number | null;
}
type RowVerdict = "fail" | "pass" | "unmeasured" | "not-judged";
interface WritingRow {
    metric: WritingMetric;
    dimension: WritingDimension;
    value: number | null;
    band: Band;
    status: WritingStatus;
    verdict: RowVerdict;
    human: HumanStanding | null;
    spans: WritingSpan[];
}
interface WritingReport {
    words: number;
    bucket: BucketName | null;
    humanReference: string;
    rows: WritingRow[];
    /** The writing gate and hallmark rows of `genres/narration/writing-gate.json` (TP-5721), apart from the calibrated rows. */
    gate: GateRow[];
    verdict: {
        pass: boolean;
        gateFails: number;
        warnings: number;
        reportOnly: number;
        gatesUnmeasured: number;
    };
}
/**
 * Scores a script's beats against the status table at the script's own length, and against the writing gate. Under
 * 150 words every calibrated and gate row is report-only; the hallmark counts still apply. `judged` holds the rows a
 * model measured (`eval writing --judge`), which count in the verdict like any gate row.
 */
declare function scoreWriting(beats: readonly WritingBeat[], check: WritingCheck, judged?: readonly GateRow[]): WritingReport;

/** The report as the fixed-width table `eval writing` prints. */
declare function formatWritingReport(report: WritingReport, source: {
    script: string;
    tableSha: string;
}): string;

/** Edits per 1k spoken words; the calibration records the dose at which each row flags 80 % of seeded human windows. */
declare const SEEDED_DOSES: readonly [1, 2, 4];
type SeededDose = (typeof SEEDED_DOSES)[number];
type Transform = (beats: readonly WritingBeat[], count: number) => WritingBeat[];
declare const SEEDED_EDITS: {
    readonly triad: Transform;
    readonly "colon-reveal": Transform;
    readonly "not-x-tail": Transform;
    readonly "voice-phrase": Transform;
    readonly "verbless-no": Transform;
    readonly downtoner: Transform;
    readonly "vague-quantifier": Transform;
    readonly closer: Transform;
    readonly flatten: (beats: readonly WritingBeat[]) => WritingBeat[];
    readonly "expand-contractions": Transform;
};
type SeededEdit = keyof typeof SEEDED_EDITS;
/** Returns the beats with the edit applied at `dose` edits per 1k words; `flatten` and `expand-contractions` change the whole script whatever the dose. */
declare function applySeededEdit(beats: readonly WritingBeat[], edit: SeededEdit, dose: SeededDose): WritingBeat[];

export { type Band, type BucketName, type CorpusDoc, DEVICE_METRICS, type DeviceMetric, FLOOR_ONLY_METRICS, type GateRow, type GateSeverity, type HallmarkBeat, MIN_REGISTER_WORDS, REGISTER_BANDS, REGISTER_MEASURES, REGISTER_METRICS, type RegisterMetric, type RowMetrics, type RowStatus, type SeededDose, type SeededEdit, type SpokenText, type StatusTable, type StatusThresholds, StatusThresholdsSchema, type TextSpan, WRITING_BANDS, WRITING_BUCKETS, WRITING_CHECK_FILE, WRITING_GATE_FILE, WRITING_MEASURES, WRITING_METRICS, type WritingBeat, type WritingCheck, type WritingGatePolicy, type WritingMetric, type WritingReport, type WritingRow, type WritingStatus, adjacentDelta, applySeededEdit, calibrateWriting, cappedRow, deviceSpans, formatWritingCheck, formatWritingReport, hallmarkHits, hallmarkSentences, humanSignalRowsAt, isNamingRefrain, numberSpans, overrideStatusTable, overrideWritingGatePolicy, parseWritingCheck, parseWritingGatePolicy, phraseSpans, reportOnlyL0Row, reportedOnlyRowsAt, rowStatus, scoreWriting, sentenceLengths, spokenText, textHallmarkRows, triadSpans, writingGatePolicy, writingGateRows };
