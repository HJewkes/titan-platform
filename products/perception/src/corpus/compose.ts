import { concatWithGaps, speechBounds, type Labels } from "@titan-design/media-replay";
import type { CorpusSpec, Term, Voice } from "./spec.js";
import { CORPUS_RATE, type SpeechStep } from "./speech.js";

type TurnLabel = NonNullable<Labels["turns"]>[number];

interface ComposedAudio {
  audio: Float32Array;
  turns: TurnLabel[];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The text a voice is given: each named term's written form swapped for its spoken reading. */
export function spokenText(text: string, terms: readonly Term[]): string {
  return terms.reduce(
    (line, term) => line.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(term.written)}(?![A-Za-z0-9])`, "g"), term.spoken),
    text,
  );
}

/** Speaks one phrase and cuts the engine's own lead and tail silence, so a label spans speech only. */
export async function speakTrimmed(step: SpeechStep, text: string, voice: Voice): Promise<Float32Array> {
  const samples = await step.speak(text, voice);
  const bounds = speechBounds(samples);
  if (!bounds) throw new Error(`${step.engine} voice ${voice.id} produced silence for "${text}"`);
  return samples.slice(bounds.start, bounds.end);
}

/**
 * Joins phrases with the spec's gaps, rotated by `rotation` so scripts do not all open on the shortest gap, then
 * adds the lead-in and trailing silence. Turn labels come from sample counts, never from engine word timings.
 */
export function composeTurns(phrases: readonly Float32Array[], pauses: CorpusSpec["pauses"], rotation = 0): ComposedAudio {
  const gaps = pauses.gapsMs;
  const parts = phrases.map((audio, i) => ({
    audio,
    gapAfterMs: i === phrases.length - 1 ? pauses.trailingMs : gaps[(rotation + i) % gaps.length]!,
  }));
  const joined = concatWithGaps(parts, CORPUS_RATE);
  const { audio, lead } = withLeadIn(joined.audio, pauses.leadingMs);
  const turns = joined.turns.map(({ samples, end }) => ({ ...spanMicros(lead, samples), end }));
  return { audio, turns };
}

interface Span {
  t0_us: number;
  t1_us: number;
}

/**
 * A wake phrase, a short gap, then the carrier sentence, as one complete turn. With no phrase, the carrier alone. The
 * phrase span comes from sample counts, never from engine word timings.
 */
export function composeKeyword(carrier: Float32Array, phrase: Float32Array | undefined, gapMs: number, pauses: CorpusSpec["pauses"]): ComposedAudio & { phrase?: Span } {
  const tail = { audio: carrier, gapAfterMs: pauses.trailingMs };
  const joined = concatWithGaps(phrase ? [{ audio: phrase, gapAfterMs: gapMs }, tail] : [tail], CORPUS_RATE);
  const { audio, lead } = withLeadIn(joined.audio, pauses.leadingMs);
  const first = joined.turns[0]!.samples;
  const speech = { start: first.start, end: joined.turns.at(-1)!.samples.end };
  const turns = [{ ...spanMicros(lead, speech), end: "complete" as const }];
  return { audio, turns, ...(phrase ? { phrase: spanMicros(lead, first) } : {}) };
}

function withLeadIn(joined: Float32Array, leadingMs: number): { audio: Float32Array; lead: number } {
  const lead = Math.round((leadingMs * CORPUS_RATE) / 1000);
  const audio = new Float32Array(lead + joined.length);
  audio.set(joined, lead);
  return { audio, lead };
}

function spanMicros(lead: number, samples: { start: number; end: number }): Span {
  return { t0_us: samplesToMicros(lead + samples.start), t1_us: samplesToMicros(lead + samples.end) };
}

export function samplesToMicros(samples: number): number {
  return Math.round((samples * 1_000_000) / CORPUS_RATE);
}
