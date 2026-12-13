import { join } from "node:path";
import { keywordSpotter } from "@titan-design/speech-keyword";
import { resample } from "@titan-design/speech-stt";
import { createSileroVad, VAD_FRAME_SAMPLES } from "@titan-design/speech-vad";
import { z } from "zod";
import { modelDir } from "../bench/models.js";
import { readRule } from "../bench/rules.js";
import { PACKAGE_DIR } from "../paths.js";
import { benchModelPath } from "../replay/pipelines/silero.js";
import { CHIRP_SAMPLES, PROBE_RATE } from "./probe.js";
import type { DetectorFactory } from "./session.js";
import { readTakesRule } from "./takes.js";

type BargeDetector = ReturnType<DetectorFactory>;
type BargeAction = NonNullable<ReturnType<BargeDetector["push"]>>;
type Env = Readonly<Record<string, string | undefined>>;

const Ms = z.number().nonnegative();
const DetectorTiming = z.object({ duckMs: Ms, windowMs: Ms, stopMs: Ms, stopWindowMs: Ms, resumeMs: Ms, warmupMs: Ms });
const VadRow = z.object({ id: z.string().min(1), model: z.string().min(1), version: z.enum(["v4", "v6.3"]), enter: z.number().min(0).max(1) });

const BargeRule = z.object({
  detector: DetectorTiming,
  vad: z.object({ default: z.string().min(1), rows: z.array(VadRow).min(1) }),
  keyword: z.object({ phrases: z.array(z.string().min(1)).min(1), model: z.string().min(1), threshold: z.number().optional() }),
  score: z.object({
    duckWindowMs: Ms,
    stopWindowMs: Ms,
    preOnsetMs: Ms,
    onsetFrameSamples: z.number().int().positive(),
    onsetFloorDb: z.number().positive(),
    echoWarmupMs: Ms,
    echoWindowMs: z.number().positive(),
    speechThreshold: z.number().min(0).max(1),
    aec3LagSamples: z.number().int().nonnegative(),
    maxAec3LagSamples: z.number().int().positive(),
  }),
});
export type BargeRule = z.infer<typeof BargeRule>;
type DetectorTiming = z.infer<typeof DetectorTiming>;
type VadRow = z.infer<typeof VadRow>;

/** Picks the VAD for a room run at run time, so one rule file serves every row the run compares. */
const VAD_ENV = "PERCEPTION_BARGE_VAD";

export const readBargeRule = (path = join(PACKAGE_DIR, "rig", "bargein.json")): BargeRule => readRule(path, BargeRule);

export function vadRow(rule: BargeRule, id = rule.vad.default): VadRow {
  const row = rule.vad.rows.find((r) => r.id === id);
  if (!row) throw new Error(`no VAD row ${id} in rig/bargein.json; rows: ${rule.vad.rows.map((r) => r.id).join(", ")}`);
  return row;
}

type State = { kind: "listening" } | { kind: "ducked"; atMs: number } | { kind: "stopped" };

interface SpeechFrame {
  startMs: number;
  endMs: number;
}

// Frame lengths are sums of floats; this keeps 20 frames of 10 ms equal to 200 ms.
const EPS_MS = 1e-6;
const speechMs = (frames: readonly SpeechFrame[]): number => frames.reduce((sum, f) => sum + f.endMs - f.startMs, 0);

/**
 * The barge-in decision as a pure state machine over VAD frames and keyword hits, timed by the frames it has been
 * fed. Time 0 is the take's first sample; `leadMs` is the stretch before the reply starts, which the warm-up skips.
 */
export class BargeMachine {
  private nowMs = 0;
  private state: State = { kind: "listening" };
  private speech: SpeechFrame[] = [];

  constructor(private readonly timing: DetectorTiming, private readonly enter: number, private readonly leadMs = 0) {}

  vad(p: number, frameMs: number): BargeAction | undefined {
    const frame = { startMs: this.nowMs, endMs: (this.nowMs += frameMs) };
    if (this.state.kind === "stopped" || frame.startMs < this.leadMs + this.timing.warmupMs - EPS_MS) return undefined;
    if (p >= this.enter) this.speech.push(frame);
    return this.state.kind === "listening" ? this.listen() : this.ducked(this.state.atMs);
  }

  /** A stop word: stops at once, warm-up or not (B4 overrides B6). */
  keyword(): BargeAction | undefined {
    if (this.state.kind === "stopped") return undefined;
    this.state = { kind: "stopped" };
    return "stop";
  }

  private listen(): BargeAction | undefined {
    this.speech = this.speech.filter((f) => f.startMs >= this.nowMs - this.timing.windowMs - EPS_MS);
    if (speechMs(this.speech) < this.timing.duckMs - EPS_MS) return undefined;
    this.state = { kind: "ducked", atMs: this.nowMs };
    this.speech = [];
    return "duck";
  }

  private ducked(atMs: number): BargeAction | undefined {
    const inWindow = this.speech.filter((f) => f.endMs <= atMs + this.timing.stopWindowMs + EPS_MS);
    if (speechMs(inWindow) >= this.timing.stopMs - EPS_MS) {
      this.state = { kind: "stopped" };
      return "stop";
    }
    if (this.nowMs - atMs < this.timing.resumeMs - EPS_MS) return undefined;
    this.state = { kind: "listening" };
    this.speech = [];
    return "resume";
  }
}

// Input samples of context kept on each side of a block: resample's kernel reaches 51 inputs at 48 to 16 kHz.
const HALO = 66;

/** 48 kHz to 16 kHz in arrival-sized pieces, with enough context that block edges leave no clicks for the VAD. */
export class Downsampler {
  private input = new Float32Array(0);
  private base = 0;
  private nextOut = 0;
  private readonly factor: number;

  constructor(private readonly fromRate: number, private readonly toRate: number) {
    this.factor = fromRate / toRate;
    if (!Number.isInteger(this.factor) || HALO % this.factor !== 0) throw new Error(`cannot stream ${fromRate} Hz to ${toRate} Hz`);
  }

  push(samples: Float32Array): Float32Array {
    const joined = new Float32Array(this.input.length + samples.length);
    joined.set(this.input);
    joined.set(samples, this.input.length);
    this.input = joined;
    const total = this.base + joined.length;
    const end = Math.floor((total - HALO) / this.factor);
    if (end <= this.nextOut) return new Float32Array(0);
    const from = Math.max(this.base, this.factor * this.nextOut - HALO);
    const block = joined.subarray(from - this.base, this.factor * end + HALO - this.base);
    const out = resample({ samples: block, sampleRate: this.fromRate }, this.toRate).samples;
    const result = out.slice(this.nextOut - from / this.factor, end - from / this.factor);
    this.nextOut = end;
    const keep = Math.max(this.base, this.factor * end - HALO);
    this.input = this.input.slice(keep - this.base);
    this.base = keep;
    return result;
  }
}

export interface VadStep {
  process(frame: Int16Array): Promise<number>;
  reset(): void;
}

export interface KeywordStep {
  accept(samples: Float32Array): readonly unknown[];
  reset(): void;
}

const VAD_RATE = 16_000;
const VAD_FRAME_MS = (VAD_FRAME_SAMPLES * 1000) / VAD_RATE;

const toInt16 = (pcm: Float32Array): Int16Array => Int16Array.from(pcm, (v) => Math.round(Math.max(-1, Math.min(1, v)) * 32767));
const asError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));


/** Cuts a stream into fixed frames, carrying the remainder to the next push. */
class Frames {
  private carry = new Float32Array(0);

  constructor(private readonly size: number) {}

  push(pcm: Float32Array): Float32Array[] {
    const joined = new Float32Array(this.carry.length + pcm.length);
    joined.set(this.carry);
    joined.set(pcm, this.carry.length);
    const frames: Float32Array[] = [];
    let at = 0;
    for (; at + this.size <= joined.length; at += this.size) frames.push(joined.slice(at, at + this.size));
    this.carry = joined.slice(at);
    return frames;
  }
}

/**
 * Wraps the machine for the probe session, whose push must answer at once: a keyword hit acts on the push that
 * completes it, while VAD probabilities settle asynchronously and act on a later push, one capture buffer late.
 * The steps are reset here, so a factory may share one VAD and one spotter across takes.
 */
export function streamingDetector(machine: BargeMachine, steps: { vad: VadStep; keyword?: KeywordStep }): BargeDetector {
  const down = new Downsampler(PROBE_RATE, VAD_RATE);
  const frames = new Frames(VAD_FRAME_SAMPLES);
  const actions: BargeAction[] = [];
  let failure: Error | undefined;
  steps.vad.reset();
  steps.keyword?.reset();
  const score = (frame: Float32Array): void =>
    void steps.vad.process(toInt16(frame)).then(
      (p) => {
        const action = machine.vad(p, VAD_FRAME_MS);
        if (action) actions.push(action);
      },
      (error: unknown) => (failure = asError(error)),
    );
  return {
    push(samples) {
      if (failure) throw failure;
      const pcm = down.push(samples);
      if ((steps.keyword?.accept(pcm).length ?? 0) > 0 && machine.keyword() === "stop") {
        actions.length = 0;
        return "stop";
      }
      frames.push(pcm).forEach(score);
      return actions.shift();
    },
  };
}

/** Runs every call on one chain, so a reset for the next take cannot overtake the last take's pending frames. */
function serialVad(vad: VadStep): VadStep {
  let chain: Promise<unknown> = Promise.resolve();
  return {
    process: (frame) => {
      const next = chain.then(() => vad.process(frame));
      chain = next.catch(() => undefined);
      return next;
    },
    reset: () => void (chain = chain.then(() => vad.reset())),
  };
}

/** The spotter loads asynchronously; audio that arrives first is held and fed once it is ready. */
class KeywordFeed implements KeywordStep {
  private spotter: KeywordStep | undefined;
  private backlog: Float32Array[] = [];
  private failure: Error | undefined;

  constructor(loading: Promise<KeywordStep>) {
    loading.then((spotter) => (this.spotter = spotter), (error: unknown) => (this.failure = asError(error)));
  }

  accept(samples: Float32Array): readonly unknown[] {
    if (this.failure) throw this.failure;
    if (!this.spotter) {
      this.backlog.push(samples);
      return [];
    }
    const hits = this.backlog.flatMap((held) => this.spotter!.accept(held));
    this.backlog = [];
    return [...hits, ...this.spotter.accept(samples)];
  }

  reset(): void {
    this.backlog = [];
    this.spotter?.reset();
  }
}

interface DetectorOptions {
  env: Env;
  write: (line: string) => void;
  rulePath?: string;
}

/** Opens Silero and the spotter once, on the first take, from the rule's VAD row and keyword list. */
function openSteps(opts: DetectorOptions): { machine: () => BargeMachine; vad: VadStep; keyword: KeywordStep } {
  const rule = readBargeRule(opts.rulePath);
  const row = vadRow(rule, opts.env[VAD_ENV] || undefined);
  const vad = createSileroVad({ modelPath: benchModelPath(row.model, opts.env), version: row.version === "v4" ? "v4" : "v6" });
  const spotter = keywordSpotter({ modelDir: join(modelDir(opts.env), rule.keyword.model), keywords: rule.keyword.phrases, threshold: rule.keyword.threshold });
  const leadMs = readTakesRule().chirp.gapMs + (CHIRP_SAMPLES * 1000) / PROBE_RATE;
  opts.write(`barge-in detector: VAD ${row.id} (enter ${row.enter}), keywords ${rule.keyword.phrases.join(", ")}`);
  return { machine: () => new BargeMachine(rule.detector, row.enter, leadMs), vad: serialVad(vad), keyword: new KeywordFeed(spotter) };
}

/** The rig's detector: models load on the first take, never when the CLI merely starts. */
export function bargeDetectors(opts: DetectorOptions): DetectorFactory {
  let steps: ReturnType<typeof openSteps> | undefined;
  return () => {
    steps ??= openSteps(opts);
    return streamingDetector(steps.machine(), steps);
  };
}
