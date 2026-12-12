import { latencyStats, type LatencyStats } from "@titan-design/media-replay";

/** The slice of an `@ennuicastr/webrtcaec3.js` instance the adapter drives; tests pass a fake. */
export interface Aec3Engine {
  analyze(data: Float32Array[]): void;
  processSize(data: Float32Array[]): number;
  process(out: Float32Array[], data: Float32Array[]): void;
  free(): void;
}

/** Builds one mono engine at `sampleRate`; the real one loads the WASM module once per adapter. */
export type Aec3Factory = (sampleRate: number) => Promise<Aec3Engine>;

export interface Aec3Options {
  sampleRate?: number;
  /** How many 10 ms render periods may be analysed ahead of the capture side before the rest wait in a queue. */
  maxRenderAhead?: number;
  factory?: Aec3Factory;
  now?: () => number;
}

export interface Aec3Stats {
  /** Render periods analysed but not yet matched by a capture period, plus those queued past the limit. */
  maxQueueDepth: number;
  /** Capture periods processed with no render period analysed for them: the reference arrived late. */
  underflows: number;
}

export interface Aec3 {
  /** Takes far-end samples of any length; complete 10 ms periods go to `analyze` as they fill. */
  render(frame: Float32Array): void;
  /** Takes mic samples of any length and returns the cleaned samples of every 10 ms period it completed. */
  capture(frame: Float32Array): Float32Array;
  /** Wall time per 10 ms period, `analyze` plus `process`, in ms. */
  msPerFrame(): LatencyStats;
  stats(): Aec3Stats;
  free(): void;
}

// AEC3 runs in 10 ms periods, and the WASM build only accepts 32 or 48 kHz; the rig uses 48 kHz throughout.
export const AEC3_SAMPLE_RATE = 48_000;
const PERIOD_MS = 10;
// The engine's own render buffer absorbs a few blocks of excess render; past that it reports an overrun and resets.
export const DEFAULT_MAX_RENDER_AHEAD = 3;

/** Loads the WASM build; the module is CommonJS, so its constructor function is the default export. */
export const wasmAec3Factory: Aec3Factory = async (sampleRate) => {
  const { default: load } = await import("@ennuicastr/webrtcaec3.js");
  const module = await load();
  return new module.AEC3(sampleRate, 1, 1);
};

/** Cuts a stream of arbitrary chunks into fixed periods, carrying the remainder to the next call. */
class Rebuffer {
  private carry = new Float32Array(0);
  constructor(private readonly period: number) {}

  push(chunk: Float32Array): Float32Array[] {
    const joined = new Float32Array(this.carry.length + chunk.length);
    joined.set(this.carry);
    joined.set(chunk, this.carry.length);
    const whole = Math.floor(joined.length / this.period);
    const periods = Array.from({ length: whole }, (_, i) => joined.slice(i * this.period, (i + 1) * this.period));
    this.carry = joined.slice(whole * this.period);
    return periods;
  }
}

class Aec3Adapter implements Aec3 {
  private readonly renderIn: Rebuffer;
  private readonly captureIn: Rebuffer;
  private readonly waiting: Float32Array[] = [];
  private readonly analyzeMs: number[] = [];
  private readonly frameMs: number[] = [];
  private analysed = 0;
  private processed = 0;
  private maxQueueDepth = 0;
  private underflows = 0;

  constructor(
    private readonly engine: Aec3Engine,
    private readonly period: number,
    private readonly limit: number,
    private readonly now: () => number,
  ) {
    this.renderIn = new Rebuffer(period);
    this.captureIn = new Rebuffer(period);
  }

  render(frame: Float32Array): void {
    this.waiting.push(...this.renderIn.push(frame));
    this.drainWaiting();
    this.maxQueueDepth = Math.max(this.maxQueueDepth, this.analysed - this.processed + this.waiting.length);
  }

  capture(frame: Float32Array): Float32Array {
    const cleaned = this.captureIn.push(frame).map((f) => this.processOne(f));
    const out = new Float32Array(cleaned.length * this.period);
    cleaned.forEach((c, i) => out.set(c, i * this.period));
    return out;
  }

  msPerFrame(): LatencyStats {
    return latencyStats(this.frameMs);
  }

  stats(): Aec3Stats {
    return { maxQueueDepth: this.maxQueueDepth, underflows: this.underflows };
  }

  free(): void {
    this.engine.free();
  }

  private timed(fn: () => void): number {
    const start = this.now();
    fn();
    return this.now() - start;
  }

  private drainWaiting(): void {
    while (this.waiting.length > 0 && this.analysed - this.processed < this.limit) {
      const frame = this.waiting.shift()!;
      this.analyzeMs.push(this.timed(() => this.engine.analyze([frame])));
      this.analysed++;
    }
  }

  private processOne(frame: Float32Array): Float32Array {
    this.drainWaiting();
    if (this.analysed <= this.processed) this.underflows++;
    const out = [new Float32Array(Math.max(this.engine.processSize([frame]), this.period))];
    const spent = this.timed(() => this.engine.process(out, [frame]));
    this.frameMs.push(spent + (this.analyzeMs[this.processed] ?? 0));
    this.processed++;
    this.drainWaiting();
    return out[0]!.subarray(0, this.period);
  }
}

/** Wraps AEC3 so callers can push render and capture in any chunk size and in any interleaving. */
export async function aec3(opts: Aec3Options = {}): Promise<Aec3> {
  const sampleRate = opts.sampleRate ?? AEC3_SAMPLE_RATE;
  const engine = await (opts.factory ?? wasmAec3Factory)(sampleRate);
  const period = (sampleRate * PERIOD_MS) / 1000;
  return new Aec3Adapter(engine, period, opts.maxRenderAhead ?? DEFAULT_MAX_RENDER_AHEAD, opts.now ?? (() => performance.now()));
}
