import type { BenchTtsEngine, Clock } from "./engine.js";
import type { PlannedSentence } from "./feed.js";

/** One sentence's timeline, in ms after the reply's first token. */
export interface SentenceTiming {
  closeAtMs: number;
  startMs: number;
  firstAudioMs: number;
  readyMs: number;
  audioMs: number;
}

export interface ReplyMetrics {
  /** First text token to the first audio sample available. */
  firstAudioMs: number;
  /** Gaps where a sentence's audio was ready only after the one before it had finished playing. */
  underruns: number;
  underrunMs: number;
  /** Synthesis time over audio time. */
  rtf: number;
  audioMs: number;
}

/**
 * Feeds one reply's sentences to the engine as each closes. The engine speaks one sentence at a time, so a
 * sentence that closes while another is being spoken starts when that one is done.
 */
export async function timeReply(engine: BenchTtsEngine, plan: readonly PlannedSentence[], clock: Clock): Promise<SentenceTiming[]> {
  const t0 = clock.now();
  const timings: SentenceTiming[] = [];
  for (const sentence of plan) {
    const wait = t0 + sentence.closeAtMs - clock.now();
    if (wait > 0) await clock.sleep(wait);
    const start = clock.now();
    let first: number | undefined;
    const audio = await engine.speak(sentence.text, () => (first ??= clock.now()));
    const ready = clock.now();
    if (audio.samples === 0) throw new Error(`${engine.name} returned no audio for "${sentence.text}"`);
    const audioMs = (audio.samples / audio.sampleRate) * 1000;
    timings.push({ closeAtMs: sentence.closeAtMs, startMs: start - t0, firstAudioMs: (first ?? ready) - t0, readyMs: ready - t0, audioMs });
  }
  return timings;
}

/**
 * Plays the sentences back at real time from the moment the first is ready: each starts when it is ready or when
 * the one before ends, whichever is later, and a start held back by readiness is an underrun of that length.
 */
export function replyMetrics(timings: readonly SentenceTiming[]): ReplyMetrics {
  const [first] = timings;
  if (!first) throw new Error("a reply has at least one sentence");
  let end = first.readyMs + first.audioMs;
  let underruns = 0;
  let underrunMs = 0;
  for (const t of timings.slice(1)) {
    const gap = t.readyMs - end;
    if (gap > 0) {
      underruns += 1;
      underrunMs += gap;
    }
    end = Math.max(t.readyMs, end) + t.audioMs;
  }
  const audioMs = timings.reduce((sum, t) => sum + t.audioMs, 0);
  const synthMs = timings.reduce((sum, t) => sum + t.readyMs - t.startMs, 0);
  return { firstAudioMs: first.firstAudioMs, underruns, underrunMs, rtf: synthMs / audioMs, audioMs };
}
