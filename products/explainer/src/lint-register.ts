import {
  MIN_REGISTER_WORDS, REGISTER_BANDS, REGISTER_MEASURES, REGISTER_METRICS, numberSpans, sentenceLengths, spokenText,
  type Band, type RegisterMetric, type SpokenText,
} from "@titan-design/prose";
import type { L0Check, L0Result } from "./eval-l0.js";
import { ruleRow } from "./lint-text.js";
import { reportedOnlyRowsAt } from "./writing-statuses.js";

/** A beat may speak one number; the rest belong on screen (TP-3813). A beat over this is "crowded". */
export const MAX_SPOKEN_NUMBERS_PER_BEAT = 1;

/**
 * The share of a script's beats that may be crowded. Calibrated on the human creator scripts, whose crowded share is
 * P25 5.5%, median 8.5%, P75 16% and P90 23.7%; the cap is P90 rounded, so it asks for a human script's worst tenth,
 * not for zero crowded beats.
 */
export const MAX_CROWDED_BEAT_SHARE = 0.24;
const NUMBERS_PER_BEAT_ID = "register:numbers-per-beat";
const SHORTEST_LAST_ID = "register:shortest-last";

export const REGISTER_CHECK_IDS: readonly string[] = [...REGISTER_METRICS.map((metric) => `register:${metric}`), NUMBERS_PER_BEAT_ID, SHORTEST_LAST_ID];

/** A line's sentence lengths in words, in spoken order. */
const lineSentenceLengths = (spoken: string): number[] => sentenceLengths(spokenText([spoken]));

/** Whether a line of two or more sentences ends on its one shortest sentence: the cadence of a button or a moral. */
export function endsOnShortest(spoken: string): boolean {
  const lengths = lineSentenceLengths(spoken);
  const last = lengths.at(-1)!;
  return lengths.length >= 2 && lengths.slice(0, -1).every((n) => n > last);
}

const below = (value: number, band: Band): boolean => band.min !== undefined && value < band.min;

/**
 * A row whose status in `doctrine/writing-check.json` is report-only or drop at the script's own length bucket is
 * reported against its band but never warns: it does not separate AI from human text at that length (TP-4662).
 */
function registerRow(metric: RegisterMetric, s: SpokenText, reportedOnly: ReadonlySet<string>): L0Result {
  const band = REGISTER_BANDS[metric];
  const value = REGISTER_MEASURES[metric](s);
  const judged = value !== undefined && s.words.length >= MIN_REGISTER_WORDS && !reportedOnly.has(metric);
  const pass = !judged || (!below(value, band) && value <= band.max);
  const threshold = value !== undefined && below(value, band) ? (band.min ?? band.max) : band.max;
  return ruleRow(`register:${metric}`, { value: value ?? 0, threshold, pass, mode: "heuristic", severity: "warning" });
}

function numbersPerBeatRow(beats: readonly { id: string; spoken: string }[], s: SpokenText): L0Result {
  const crowded = beats.filter((beat) => numberSpans(spokenText([beat.spoken]).text).length > MAX_SPOKEN_NUMBERS_PER_BEAT);
  const share = beats.length === 0 ? 0 : crowded.length / beats.length;
  const pass = s.words.length < MIN_REGISTER_WORDS || share <= MAX_CROWDED_BEAT_SHARE;
  return ruleRow(NUMBERS_PER_BEAT_ID, {
    value: share, threshold: MAX_CROWDED_BEAT_SHARE, pass, mode: "heuristic", severity: "warning", beats: crowded.map((beat) => beat.id),
  });
}

/**
 * The share of multi-sentence beats that end on their shortest sentence, against the share chance gives (1 in k for a
 * beat of k sentences). Reported only: no human band exists at beat level, so it never warns (TP-4308).
 */
function shortestLastRow(beats: readonly { id: string; spoken: string }[]): L0Result {
  const multi = beats.filter((beat) => lineSentenceLengths(beat.spoken).length >= 2);
  const ending = multi.filter((beat) => endsOnShortest(beat.spoken));
  const chance = multi.reduce((sum, beat) => sum + 1 / lineSentenceLengths(beat.spoken).length, 0);
  const share = (n: number): number => (multi.length === 0 ? 0 : n / multi.length);
  return ruleRow(SHORTEST_LAST_ID, {
    value: share(ending.length), threshold: share(chance), pass: true, mode: "heuristic", severity: "warning", beats: ending.map((beat) => beat.id),
  });
}

/** Q-V11: how far the spoken register sits from human explainers, one warning row a metric; never a gate. */
export const registerCheck: L0Check = ({ script }) => {
  const parsed = spokenText(script.beats.map((beat) => beat.spoken));
  const reportedOnly = reportedOnlyRowsAt(parsed.words.length);
  return [...REGISTER_METRICS.map((metric) => registerRow(metric, parsed, reportedOnly)), numbersPerBeatRow(script.beats, parsed), shortestLastRow(script.beats)];
};
