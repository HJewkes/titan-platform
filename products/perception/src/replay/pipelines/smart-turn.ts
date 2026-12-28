import { performance } from "node:perf_hooks";
import type { Emit, ReplayPipeline } from "@titan-design/media-replay";
import type { Vad } from "@titan-design/speech-vad";
import { WINDOW_SAMPLES, type TurnPrediction } from "@titan-design/turn-detect";
import { z } from "zod";
import { frameEndUs, scoredChunks, type AudioFrame } from "./silero.js";
import { VAD_CHUNK_SAMPLES } from "./rebuffer.js";
import { GateParams, speechGate, type SpeechGate } from "./silence-timer.js";

const SmartTurnParams = GateParams.extend({
  /** Silence after which Smart Turn is asked whether the turn is over. */
  stopMs: z.number().positive(),
  /** Silence that closes the turn whatever the model said. */
  fallbackMs: z.number().positive(),
  /** Audio kept from before the gate opened, so the model hears the turn's first word whole. */
  preRollMs: z.number().nonnegative(),
  threshold: z.number().min(0).max(1),
});
export type SmartTurnParams = z.infer<typeof SmartTurnParams>;

export const parseSmartTurnParams = (params: unknown): SmartTurnParams => SmartTurnParams.parse(params ?? {});

/** A Smart Turn detector; one in another process reports its own model time, so the hand-over is timed apart. */
interface TimedDetector {
  predict(samples16k: Float32Array): Promise<TurnPrediction & { inferenceMs?: number }>;
}

interface SmartTurnDeps {
  vad: Vad;
  /** Called on the first prediction, so the model loads once per run and outside the timed call. */
  detector: () => Promise<TimedDetector>;
  /**
   * Fast mode: unpaced frames carry no wall time, so each answer is applied at the frame that asked, as if inference
   * were instant, and the log stays reproducible. Real time leaves it off, so frames keep pace while the model runs.
   */
  waitForPredictions: boolean;
  now?: () => number;
}

const SAMPLES_PER_US = 16_000 / 1_000_000;
const CHUNK_US = VAD_CHUNK_SAMPLES / SAMPLES_PER_US;

/** The clip's audio so far, holding only the last Smart Turn window plus one frame. */
export class TurnAudio {
  private chunks: { start: number; samples: Float32Array }[] = [];
  private total = 0;

  get length(): number {
    return this.total;
  }

  append(samples: Float32Array): void {
    this.chunks.push({ start: this.total, samples });
    this.total += samples.length;
    const keepFrom = this.total - WINDOW_SAMPLES;
    while (this.chunks.length > 1 && this.chunks[0]!.start + this.chunks[0]!.samples.length <= keepFrom) this.chunks.shift();
  }

  /** From sample `start` to now, cut to the last window. */
  since(start: number): Float32Array {
    const from = Math.max(0, start, this.total - WINDOW_SAMPLES);
    const out = new Float32Array(this.total - from);
    for (const { start: at, samples } of this.chunks) {
      const skip = Math.max(0, from - at);
      if (skip < samples.length) out.set(samples.subarray(skip), at + skip - from);
    }
    return out;
  }
}

interface Answer {
  probability: number;
  complete: boolean;
  /** The note's attributes for timing: `inference_ms`, plus `handover_ms` when the model ran in another process. */
  timing: Record<string, number>;
}
type Outcome = Answer | { error: unknown };

/** The one prediction in flight for a turn; a new one is asked only once this one is applied. */
interface Pending {
  /** The voiced end it was asked after: any later voiced chunk, or a closed gate, makes its answer stale. */
  afterUs: number;
  /** Never rejects, so a prediction no frame waits on leaves no unhandled rejection. */
  settled: Promise<void>;
  outcome?: Outcome;
}

interface Turn {
  gate: SpeechGate;
  audio: TurnAudio;
  startSample: number;
  /** The voiced end the last prediction was made after; one prediction per pause. */
  askedAfterUs: number | undefined;
  pending: Pending | undefined;
}

const timing = (wallMs: number, modelMs: number | undefined): Record<string, number> =>
  modelMs === undefined ? { inference_ms: wallMs } : { inference_ms: modelMs, handover_ms: Math.max(0, wallMs - modelMs) };

function request(turn: Turn, deps: SmartTurnDeps): Pending {
  turn.askedAfterUs = turn.gate.lastVoicedEndUs;
  const now = deps.now ?? (() => performance.now());
  const samples = turn.audio.since(turn.startSample);
  const pending: Pending = { afterUs: turn.gate.lastVoicedEndUs, settled: Promise.resolve() };
  pending.settled = deps.detector().then(async (detector) => {
    const started = now();
    const { probability, complete, inferenceMs } = await detector.predict(samples);
    pending.outcome = { probability, complete, timing: timing(now() - started, inferenceMs) };
  }).catch((error: unknown) => {
    pending.outcome = { error };
  });
  return pending;
}

/**
 * Applies an answered prediction: a fresh complete closes the turn. A stale one is still noted, as `discarded`, with
 * its verdict under `discarded_complete`: the scorer takes a note's boolean `complete` as a classifier decision.
 */
function applySettled(turn: Turn, emit: Emit): void {
  const { pending } = turn;
  if (!pending?.outcome) return;
  turn.pending = undefined;
  const outcome = pending.outcome;
  if ("error" in outcome) throw outcome.error;
  const { probability, complete } = outcome;
  if (!turn.gate.open || turn.gate.lastVoicedEndUs !== pending.afterUs) {
    emit("note", { model: "smart-turn", probability, discarded: true, discarded_complete: complete, ...outcome.timing });
    return;
  }
  emit("note", { model: "smart-turn", probability, complete, ...outcome.timing });
  if (!complete) return;
  emit("endpoint", { reason: "model", segment_t1_us: turn.gate.lastVoicedEndUs });
  turn.gate.close();
}

function onChunks(turn: Turn, chunks: readonly { p: number; endUs: number }[], frame: AudioFrame, preRollUs: number): void {
  for (const chunk of chunks) {
    if (!turn.gate.observe(chunk.p, chunk.endUs)) continue;
    const onsetUs = chunk.endUs - CHUNK_US - preRollUs;
    turn.startSample = turn.audio.length - Math.round((frameEndUs(frame) - onsetUs) * SAMPLES_PER_US);
    turn.askedAfterUs = undefined;
  }
}

/** Closes the turn at the fallback silence whatever is pending; asks the model at the stop if nothing is. */
async function decide(turn: Turn, nowUs: number, params: SmartTurnParams, ctx: { deps: SmartTurnDeps; emit: Emit }): Promise<void> {
  const silenceUs = turn.gate.silenceUs(nowUs);
  if (silenceUs >= params.fallbackMs * 1000) {
    ctx.emit("endpoint", { reason: "fallback", segment_t1_us: turn.gate.lastVoicedEndUs });
    turn.gate.close();
    return;
  }
  if (silenceUs < params.stopMs * 1000 || turn.pending || turn.askedAfterUs === turn.gate.lastVoicedEndUs) return;
  turn.pending = request(turn, ctx.deps);
  if (!ctx.deps.waitForPredictions) return;
  await turn.pending.settled;
  applySettled(turn, ctx.emit);
}

/**
 * The Silero v6.3 gate stops at `stopMs` of silence and asks Smart Turn about the turn so far.
 * Incomplete waits for the next pause; `fallbackMs` of silence closes the turn regardless.
 * In real time a push never waits on the model: the answer is applied at the first frame after it arrives, and is
 * discarded if speech resumed meanwhile. Flush waits for it, so nothing is emitted after the clip ends.
 */
export function smartTurnPipeline(deps: SmartTurnDeps, params: SmartTurnParams) {
  return (emit: Emit): ReplayPipeline => {
    deps.vad.reset();
    const turn: Turn = { gate: speechGate(params), audio: new TurnAudio(), startSample: 0, askedAfterUs: undefined, pending: undefined };
    const score = scoredChunks(deps.vad, emit);
    const push = async (frame: AudioFrame) => {
      turn.audio.append(frame.samples);
      onChunks(turn, await score(frame), frame, params.preRollMs * 1000);
      applySettled(turn, emit);
      if (turn.gate.open) await decide(turn, frameEndUs(frame), params, { deps, emit });
    };
    const flush = async () => {
      await turn.pending?.settled;
      applySettled(turn, emit);
    };
    return { push: (frame) => (frame.kind === "audio" ? push(frame) : undefined), flush };
  };
}
