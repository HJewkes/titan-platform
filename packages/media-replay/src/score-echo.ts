export interface ReplySpan {
  t0_us: number;
  t1_us: number;
}

export interface EchoVad {
  /** Speech probability per frame of the processed stream; frame `i` starts at `i * frameUs`. */
  p: readonly number[];
  frameUs: number;
  threshold: number;
}

export interface EchoScoreInput {
  /** The microphone before the canceller, sample-paired with `processed`. Without it there is no ERLE. */
  raw?: Float32Array;
  processed: Float32Array;
  sampleRate: number;
  /** Stretches where only the reply plays, in stream time. */
  replyOnlySpans: readonly ReplySpan[];
  /** A window or frame that starts before this stream time is warm-up. */
  warmupUs: number;
  /** Window length; defaults to 500 ms. */
  windowUs?: number;
  vad?: EchoVad;
}

export interface EchoPart {
  windows: number;
  /** Per window, 10·log10(raw power / processed power). Silent processed audio gives `Infinity`; a silent raw window gives no value. */
  erleDb: number[];
  /** Per window, the processed stream's RMS in dB re full scale (1.0). */
  residualDbfs: number[];
  vadFrames: number;
  speechFrames: number;
  /** `speechFrames / vadFrames`, `undefined` with no VAD frames. */
  speechShare: number | undefined;
}

export interface EchoScore {
  warmup: EchoPart;
  /** Everything from `warmupUs` on: the headline figure. */
  main: EchoPart;
}

const DEFAULT_WINDOW_US = 500_000;

function meanSquare(samples: Float32Array, start: number, end: number): number {
  let sum = 0;
  for (let i = start; i < end; i++) sum += samples[i]! * samples[i]!;
  return sum / (end - start);
}

/** Whole windows tiling each span from its start; a short tail is dropped. */
function windowsOf(spans: readonly ReplySpan[], windowUs: number): number[] {
  return spans.flatMap((span) => {
    const count = Math.floor((span.t1_us - span.t0_us) / windowUs);
    return Array.from({ length: Math.max(0, count) }, (_, i) => span.t0_us + i * windowUs);
  });
}

function emptyPart(): EchoPart {
  return { windows: 0, erleDb: [], residualDbfs: [], vadFrames: 0, speechFrames: 0, speechShare: undefined };
}

function addWindow(part: EchoPart, input: EchoScoreInput, startUs: number, windowUs: number): void {
  const start = Math.round((startUs * input.sampleRate) / 1e6);
  const end = start + Math.round((windowUs * input.sampleRate) / 1e6);
  if (end > input.processed.length) return;
  const processedPower = meanSquare(input.processed, start, end);
  part.windows++;
  part.residualDbfs.push(10 * Math.log10(processedPower));
  if (!input.raw) return;
  const rawPower = meanSquare(input.raw, start, end);
  if (rawPower > 0) part.erleDb.push(10 * Math.log10(rawPower / processedPower));
}

function addVad(parts: EchoScore, vad: EchoVad, spans: readonly ReplySpan[], warmupUs: number): void {
  vad.p.forEach((p, i) => {
    const t = i * vad.frameUs;
    if (!spans.some((span) => t >= span.t0_us && t + vad.frameUs <= span.t1_us)) return;
    const part = t < warmupUs ? parts.warmup : parts.main;
    part.vadFrames++;
    if (p >= vad.threshold) part.speechFrames++;
  });
}

/**
 * Residual echo over the reply-only spans: ERLE, residual level and the speech-like share, each
 * split into warm-up and after so a canceller's convergence does not dilute its settled figure.
 */
export function echoScore(input: EchoScoreInput): EchoScore {
  if (input.raw && input.raw.length !== input.processed.length) throw new Error("raw and processed must be sample-paired");
  const windowUs = input.windowUs ?? DEFAULT_WINDOW_US;
  const score: EchoScore = { warmup: emptyPart(), main: emptyPart() };
  for (const startUs of windowsOf(input.replyOnlySpans, windowUs)) {
    addWindow(startUs < input.warmupUs ? score.warmup : score.main, input, startUs, windowUs);
  }
  if (input.vad) addVad(score, input.vad, input.replyOnlySpans, input.warmupUs);
  for (const part of [score.warmup, score.main]) {
    part.speechShare = part.vadFrames === 0 ? undefined : part.speechFrames / part.vadFrames;
  }
  return score;
}
