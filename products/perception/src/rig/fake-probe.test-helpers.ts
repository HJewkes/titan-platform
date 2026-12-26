import { PassThrough } from "node:stream";
import { z } from "zod";
import { CHIRP_SAMPLES, encodeFrame, FrameDecoder, PROBE_RATE, type PipedChild, type RawFrame } from "./probe.js";

/** The fields any down command may carry. */
const Command = z.object({ id: z.string().optional(), amp: z.number().optional(), db: z.number().optional(), rampMs: z.number().optional(), t: z.string().optional() });

interface FakeProbeOptions {
  /** Samples per render and capture callback. */
  buffer?: number;
  /** Mic = rendered × echoGain, as if the speaker sat right beside the mic. */
  echoGain?: number;
  /** Emit a clk frame every this many callbacks. */
  clockEvery?: number;
  /** Never exit on quit, so the client has to kill it. */
  ignoreQuit?: boolean;
  /** How far mach_continuous_time is ahead of mach_absolute_time, in ns. */
  sleptNs?: bigint;
  /** Break right after the nth event named `event`: die (`exit`), or stay up but send nothing more until told to quit (`stall`). */
  breakAt?: { event: string; nth: number; by: "exit" | "stall" };
}

interface Reply {
  id: string;
  pcm: Float32Array;
  at: number;
  started: boolean;
}

interface Ramp {
  from: number;
  to: number;
  n: number;
  k: number;
  stop: boolean;
}

/** The probe's chirp, from its documented formula, so tests can look for it in what was rendered. */
export function chirpSignal(amp = 0.5): Float32Array {
  const f0 = 1000, f1 = 8000, T = CHIRP_SAMPLES / PROBE_RATE, fade = 48;
  return Float32Array.from({ length: CHIRP_SAMPLES }, (_, i) => {
    const t = i / PROBE_RATE;
    const e = Math.min(i, CHIRP_SAMPLES - 1 - i);
    const w = e < fade ? 0.5 * (1 - Math.cos((Math.PI * e) / fade)) : 1;
    return amp * w * Math.sin(2 * Math.PI * (f0 * t + ((f1 - f0) * t * t) / (2 * T)));
  });
}

/**
 * A probe child that speaks the real frame codec with no device: it renders queued replies with gain ramps and
 * chirps into `ren` frames and echoes them back as `cap` frames, as fast as the event loop turns.
 */
export class FakeProbe implements PipedChild {
  readonly pid = 4242;
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly done: Promise<number | null>;
  /** Every down frame the client sent, decoded. */
  readonly received: RawFrame[] = [];
  readonly args: readonly string[];
  private resolveDone!: (code: number | null) => void;
  private readonly decoder = new FrameDecoder();
  private readonly commands: RawFrame[] = [];
  private readonly replies: Reply[] = [];
  private gain = 1;
  private ramp: Ramp | undefined;
  private chirpAt: number | undefined;
  private chirpAmp = 0.5;
  private renIdx = 0;
  private capIdx = 0;
  private calls = 0;
  private running = true;
  /** Set once the probe has broken by stalling. */
  stalled = false;
  private seen = 0;
  private readonly abs = 1_000_000_000n;

  constructor(args: readonly string[], private readonly opts: FakeProbeOptions = {}) {
    this.args = args;
    this.done = new Promise((resolve) => (this.resolveDone = resolve));
    this.stdin.on("data", (chunk: Buffer) => this.onCommands(this.decoder.push(chunk)));
    this.stdin.on("end", () => this.quit());
    this.event({ what: "hello", protocol: 1, mode: "run", pid: this.pid, rate: PROBE_RATE });
    setImmediate(() => this.tick());
  }

  kill(): void {
    this.finish(null);
  }

  private onCommands(frames: RawFrame[]): void {
    this.received.push(...frames);
    for (const frame of frames) {
      if (frame.typeByte === "Q") this.quit();
      else if (frame.typeByte === "K") this.clock("ping", Command.parse(frame.header).t);
      else this.commands.push(frame);
    }
  }

  private quit(): void {
    if (this.opts.ignoreQuit || !this.running) return;
    this.event({ what: "stats", droppedCap: 0, droppedRen: 0 });
    this.event({ what: "bye" });
    this.finish(0);
  }

  private finish(code: number | null): void {
    if (!this.running) return;
    this.running = false;
    // As on a real pipe whose reader is gone, a later write fails with an 'error' event.
    this.stdin._transform = (_chunk, _encoding, done) => done(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
    this.stdout.end();
    this.resolveDone(code);
  }

  private write(typeByte: string, header: object, pcm?: Float32Array): void {
    if (this.running && !this.stalled) this.stdout.write(encodeFrame(typeByte, header, pcm));
  }

  private event(body: Record<string, unknown>): void {
    this.write("e", body);
    const { breakAt } = this.opts;
    if (!breakAt || body.what !== breakAt.event || ++this.seen !== breakAt.nth) return;
    if (breakAt.by === "exit") this.finish(1);
    else this.stalled = true;
  }

  private clock(src: "timer" | "ping", t?: string): void {
    const abs = this.abs + BigInt(this.renIdx) * 20_833n;
    this.write("k", { abs: String(abs), cont: String(abs + (this.opts.sleptNs ?? 0n)), src, ...(t === undefined ? {} : { t }) });
  }

  private tick(): void {
    if (!this.running || this.stalled) return;
    const n = this.opts.buffer ?? 480;
    this.applyCommands();
    const rendered = new Float32Array(n);
    const gainStart = this.gain;
    const first = this.replies[0];
    for (let i = 0; i < n; i++) rendered[i] = this.renderSample(this.renIdx + i);
    const hostAbs = String(this.abs + BigInt(this.renIdx) * 20_833n);
    this.write("r", { gainEnd: this.gain, gainStart, hostAbs, idx: this.renIdx, n, replyId: first?.id ?? null, replyIdx: first?.at ?? null, tsFlags: 7 }, rendered);
    const mic = rendered.map((v) => v * (this.opts.echoGain ?? 0.5));
    this.write("c", { hostAbs, idx: this.capIdx, n, status: 0, tsFlags: 7 }, mic);
    this.renIdx += n;
    this.capIdx += n;
    if (++this.calls % (this.opts.clockEvery ?? 100) === 1) this.clock("timer");
    setImmediate(() => this.tick());
  }

  private applyCommands(): void {
    for (const frame of this.commands.splice(0)) {
      const header = Command.parse(frame.header);
      if (frame.typeByte === "P") this.replies.push({ id: header.id ?? "", pcm: frame.pcm!, at: 0, started: false });
      if (frame.typeByte === "C") this.startChirp(header.amp ?? 0.5);
      if (frame.typeByte === "G") this.startRamp(10 ** ((header.db ?? 0) / 20), header.rampMs ?? 0, false);
      if (frame.typeByte === "S") this.startRamp(0, header.rampMs ?? 0, true);
    }
  }

  private startChirp(amp: number): void {
    this.chirpAt = this.renIdx;
    this.chirpAmp = amp;
    this.event({ what: "chirp", idx: this.renIdx, amp, n: CHIRP_SAMPLES });
  }

  private startRamp(to: number, rampMs: number, stop: boolean): void {
    if (this.ramp?.stop) return this.event({ what: "gainIgnored", idx: this.renIdx, reason: "stopping" });
    const n = Math.max(1, Math.round(rampMs * 48));
    this.ramp = { from: this.gain, to, n, k: 0, stop };
    this.event({ what: "gain", idx: this.renIdx, from: this.gain, to, n });
  }

  private renderSample(idx: number): number {
    this.stepRamp(idx);
    const reply = this.replies[0];
    let value = 0;
    if (reply) {
      if (!reply.started) {
        reply.started = true;
        this.event({ what: "replyStart", id: reply.id, idx, len: reply.pcm.length });
      }
      value = reply.pcm[reply.at++]! * this.gain;
      if (reply.at >= reply.pcm.length) this.endReply(idx + 1, true);
    }
    if (this.chirpAt !== undefined && idx - this.chirpAt < CHIRP_SAMPLES) value += chirpSignal(this.chirpAmp)[idx - this.chirpAt]!;
    return value;
  }

  private stepRamp(idx: number): void {
    const ramp = this.ramp;
    if (!ramp) return;
    ramp.k++;
    this.gain = ramp.from + ((ramp.to - ramp.from) * ramp.k) / ramp.n;
    if (ramp.k < ramp.n) return;
    this.ramp = undefined;
    if (!ramp.stop) return;
    this.event({ what: "stopped", zeroIdx: idx, flushedThrough: this.replies.at(-1)?.id ?? null });
    while (this.replies.length > 0) this.endReply(idx + 1, false);
    this.gain = 1;
  }

  private endReply(idx: number, complete: boolean): void {
    const reply = this.replies.shift()!;
    this.event({ what: "replyEnd", id: reply.id, idx, played: reply.at, complete });
  }
}

/** A spawner handing out fake probes and remembering each, so a test can read what was sent to it. */
export function fakeProbeSpawner(opts: FakeProbeOptions = {}): { spawn: (command: string, args: readonly string[]) => FakeProbe; spawned: FakeProbe[] } {
  const spawned: FakeProbe[] = [];
  return {
    spawned,
    spawn: (_command, args) => {
      const probe = new FakeProbe(args, opts);
      spawned.push(probe);
      return probe;
    },
  };
}
