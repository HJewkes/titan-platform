import type { Labels, ReplayEvent } from "./schemas.js";

type TurnLabel = NonNullable<Labels["turns"]>[number];

export interface VadScore {
  /** Speech frames at or above threshold, over speech frames; `undefined` with none. */
  speechRecall: number | undefined;
  /** Non-speech frames at or above threshold, over non-speech frames; `undefined` with none. */
  falseSpeechRate: number | undefined;
  speechFrames: number;
  speechHits: number;
  nonSpeechFrames: number;
  falseFrames: number;
  /** Rises to the threshold outside every turn span. */
  falseOnsets: number;
  /** Time covered by the non-speech frames, the denominator for pooling onsets over clips. */
  nonSpeechHours: number;
  falseOnsetsPerHour: number | undefined;
  /** Per turn that drops before the next one starts: clip time of that drop minus `t1_us`. */
  endDelayMs: number[];
}

interface VadFrame {
  t_us: number;
  /** Up to the next `vad` event; the last one repeats the step before it. */
  spanUs: number;
  speaking: boolean;
}

const US_PER_HOUR = 3_600_000_000;

function vadFrames(events: readonly ReplayEvent[], threshold: number): VadFrame[] {
  const points = events.flatMap((e) => {
    const p = e.attrs?.p;
    return e.kind === "vad" && typeof p === "number" ? [{ t_us: e.clip_t_us, speaking: p >= threshold }] : [];
  });
  return points.map((point, i) => {
    const next = points[i + 1]?.t_us;
    const spanUs = next === undefined ? point.t_us - (points[i - 1]?.t_us ?? point.t_us) : next - point.t_us;
    return { ...point, spanUs };
  });
}

function endDelaysMs(turns: readonly TurnLabel[], frames: readonly VadFrame[]): number[] {
  return turns.flatMap((turn, i) => {
    const next = turns[i + 1]?.t0_us ?? Number.POSITIVE_INFINITY;
    const drop = frames.find((f) => !f.speaking && f.t_us >= turn.t1_us);
    return drop && drop.t_us < next ? [(drop.t_us - turn.t1_us) / 1000] : [];
  });
}

const ratio = (numerator: number, denominator: number) => (denominator === 0 ? undefined : numerator / denominator);

/**
 * Scores `vad` events (`attrs.p`) against turn spans, in clip time so a fast replay scores the
 * same as a real-time one. `undefined` when no `vad` event carries a probability.
 */
export function vadScore(turns: readonly TurnLabel[], events: readonly ReplayEvent[], options: { threshold: number }): VadScore | undefined {
  const frames = vadFrames(events, options.threshold);
  if (frames.length === 0) return undefined;
  const inSpeech = (f: VadFrame) => turns.some((turn) => f.t_us >= turn.t0_us && f.t_us < turn.t1_us);
  const speech = frames.filter(inSpeech);
  const quiet = frames.filter((f) => !inSpeech(f));
  const speechHits = speech.filter((f) => f.speaking).length;
  const falseFrames = quiet.filter((f) => f.speaking).length;
  const falseOnsets = frames.filter((f, i) => f.speaking && !frames[i - 1]?.speaking && !inSpeech(f)).length;
  const nonSpeechHours = quiet.reduce((sum, f) => sum + f.spanUs, 0) / US_PER_HOUR;
  return {
    speechRecall: ratio(speechHits, speech.length),
    falseSpeechRate: ratio(falseFrames, quiet.length),
    speechFrames: speech.length,
    speechHits,
    nonSpeechFrames: quiet.length,
    falseFrames,
    falseOnsets,
    nonSpeechHours,
    falseOnsetsPerHour: ratio(falseOnsets, nonSpeechHours),
    endDelayMs: endDelaysMs(turns, frames),
  };
}
