import { performance } from "node:perf_hooks";
import type { Emit, ReplayPipeline } from "@titan-design/media-replay";
import type { Vad } from "@titan-design/speech-vad";
import { WINDOW_SAMPLES, type TurnDetector } from "@titan-design/turn-detect";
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

interface SmartTurnDeps {
  vad: Vad;
  /** Called on the first prediction, so the model loads once per run and outside the timed call. */
  detector: () => Promise<TurnDetector>;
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

interface Turn {
  gate: SpeechGate;
  audio: TurnAudio;
  startSample: number;
  /** The voiced end the last prediction was made after; one prediction per pause. */
  askedAfterUs: number | undefined;
}

async function predict(turn: Turn, deps: SmartTurnDeps, emit: Emit): Promise<boolean> {
  turn.askedAfterUs = turn.gate.lastVoicedEndUs;
  const detector = await deps.detector();
  const now = deps.now ?? (() => performance.now());
  const started = now();
  const { probability, complete } = await detector.predict(turn.audio.since(turn.startSample));
  emit("note", { model: "smart-turn", probability, complete, inference_ms: now() - started });
  return complete;
}

function onChunks(turn: Turn, chunks: readonly { p: number; endUs: number }[], frame: AudioFrame, preRollUs: number): void {
  for (const chunk of chunks) {
    if (!turn.gate.observe(chunk.p, chunk.endUs)) continue;
    const onsetUs = chunk.endUs - CHUNK_US - preRollUs;
    turn.startSample = turn.audio.length - Math.round((frameEndUs(frame) - onsetUs) * SAMPLES_PER_US);
    turn.askedAfterUs = undefined;
  }
}

/** Closes the turn when the model says complete at the stop, or at the fallback silence. */
async function decide(turn: Turn, silenceUs: number, params: SmartTurnParams, ctx: { deps: SmartTurnDeps; emit: Emit }): Promise<void> {
  let reason: "model" | "fallback" | undefined;
  if (silenceUs >= params.fallbackMs * 1000) reason = "fallback";
  else if (silenceUs >= params.stopMs * 1000 && turn.askedAfterUs !== turn.gate.lastVoicedEndUs) {
    if (await predict(turn, ctx.deps, ctx.emit)) reason = "model";
  }
  if (!reason) return;
  ctx.emit("endpoint", { reason, segment_t1_us: turn.gate.lastVoicedEndUs });
  turn.gate.close();
}

/**
 * The Silero v6.3 gate stops at `stopMs` of silence and asks Smart Turn about the turn so far.
 * Incomplete waits for the next pause; `fallbackMs` of silence closes the turn regardless.
 */
export function smartTurnPipeline(deps: SmartTurnDeps, params: SmartTurnParams) {
  return (emit: Emit): ReplayPipeline => {
    deps.vad.reset();
    const turn: Turn = { gate: speechGate(params), audio: new TurnAudio(), startSample: 0, askedAfterUs: undefined };
    const score = scoredChunks(deps.vad, emit);
    const push = async (frame: AudioFrame) => {
      turn.audio.append(frame.samples);
      onChunks(turn, await score(frame), frame, params.preRollMs * 1000);
      if (turn.gate.open) await decide(turn, turn.gate.silenceUs(frameEndUs(frame)), params, { deps, emit });
    };
    return { push: (frame) => (frame.kind === "audio" ? push(frame) : undefined), flush: () => undefined };
  };
}
