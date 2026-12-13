import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { encodeWav } from "@titan-design/speech-tts";
import { TAKE_AEC3, TAKE_MIC, TAKE_REFERENCE } from "./aec3-offline.js";
import { CHIRP_SAMPLES, PROBE_RATE, type UpFrame } from "./probe.js";
import type { Take } from "./takes.js";

export const TAKE_WITNESS = "witness.wav";
export const TAKE_LOG = "log.jsonl";
export const TAKE_META = "take.json";

// Host-clock offsets that move by more than this mean the Mac slept mid-take (the probe's own guidance).
const CLOCK_JUMP_NS = 1_000_000n;

/** One stream of a take, placed by sample index; a gap in the probe's indices is filled with zeros and counted. */
class Track {
  private chunks: Float32Array[] = [];
  firstIdx: number | undefined;
  private nextIdx = 0;
  droppedSamples = 0;

  put(idx: number, pcm: Float32Array): void {
    if (this.firstIdx === undefined) this.firstIdx = this.nextIdx = idx;
    if (idx > this.nextIdx) {
      this.droppedSamples += idx - this.nextIdx;
      this.chunks.push(new Float32Array(idx - this.nextIdx));
    }
    const skip = Math.max(0, this.nextIdx - idx);
    this.chunks.push(pcm.subarray(skip));
    this.nextIdx = Math.max(this.nextIdx, idx + pcm.length);
  }

  samples(): Float32Array {
    const out = new Float32Array(this.chunks.reduce((sum, c) => sum + c.length, 0));
    let at = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out;
  }

  get length(): number {
    return this.nextIdx - (this.firstIdx ?? 0);
  }
}

type Phase = "armed" | "recording" | "ending" | "done";

/**
 * Records one take from the render buffer holding its start chirp to the render buffer holding the end of its end
 * chirp, so the reference always carries both chirps. The capture streams cover the same span of time.
 */
export class TakeRecorder {
  private phase: Phase = "armed";
  private startIdx = 0;
  private endIdx = Number.POSITIVE_INFINITY;
  private readonly ren = new Track();
  private readonly cap = new Track();
  private readonly aec3 = new Track();
  private readonly log: string[] = [];
  private readonly offsets: bigint[] = [];
  private captureRate = PROBE_RATE;
  private readonly notes: Record<string, unknown> = {};
  private finished!: () => void;
  /** Settles once the buffer holding the end chirp's last sample is recorded. */
  readonly complete = new Promise<void>((resolve) => (this.finished = resolve));

  constructor(readonly take: Take, readonly dir: string, private readonly now: () => bigint) {}

  /** Takes every up frame while the take is open; the chirp events open and close its window. */
  frame(frame: UpFrame): void {
    if (this.phase === "done") return;
    this.logLine(frame.type, frame.header);
    if (frame.type === "evt") this.event(frame.header);
    else if (frame.type === "clk") this.offsets.push(BigInt(frame.header.cont) - BigInt(frame.header.abs));
    else if (frame.type === "cap" && this.phase !== "armed") this.cap.put(frame.header.idx, frame.pcm);
    else if (frame.type === "ren") this.render(frame.header.idx, frame.pcm);
  }

  /** Called before the end chirp is sent, so the next chirp event closes the window. */
  ending(): void {
    this.phase = "ending";
  }

  cleaned(idx: number, pcm: Float32Array): void {
    if (this.phase !== "armed" && this.phase !== "done") this.aec3.put(idx, pcm);
  }

  /** A line the rig itself adds to the log: commands, detector decisions, the owner player's start. */
  note(kind: string, fields: Record<string, unknown>): void {
    this.logLine(kind, fields);
    if (kind === "owner") this.notes.ownerStart = fields;
  }

  setCaptureRate(rate: number): void {
    this.captureRate = rate;
  }

  private logLine(kind: string, header: object): void {
    this.log.push(JSON.stringify({ t: String(this.now()), kind, ...header }));
  }

  private event(header: { what: string } & Record<string, unknown>): void {
    if (header.what !== "chirp") return;
    if (this.phase === "armed") {
      this.startIdx = Number(header.idx);
      this.phase = "recording";
    } else if (this.phase === "ending") {
      this.endIdx = Number(header.idx) + CHIRP_SAMPLES;
    }
  }

  private render(idx: number, pcm: Float32Array): void {
    if (this.phase === "armed" || idx + pcm.length <= this.startIdx) return;
    this.ren.put(idx, pcm);
    if (idx + pcm.length >= this.endIdx) {
      this.phase = "done";
      this.finished();
    }
  }

  private voidReasons(): string[] {
    const reasons: string[] = [];
    const [first, ...rest] = this.offsets;
    if (first !== undefined && rest.some((o) => (o > first ? o - first : first - o) > CLOCK_JUMP_NS)) reasons.push("host clock offset moved: the Mac slept");
    if (this.ren.droppedSamples > 0 || this.cap.droppedSamples > 0) reasons.push("the probe dropped records");
    return reasons;
  }

  /** What a scorer needs to place each stream: its first index on its own probe counter, and nothing trimmed. */
  private meta(): object {
    const stream = (track: Track, rate: number): object => ({ firstIdx: track.firstIdx ?? null, samples: track.length, droppedSamples: track.droppedSamples, sampleRate: rate });
    return {
      take: this.take,
      streams: {
        ref: { file: TAKE_REFERENCE, counter: "render", ...stream(this.ren, PROBE_RATE) },
        mic: { file: TAKE_MIC, counter: "capture", ...stream(this.cap, this.captureRate) },
        ...(this.aec3.firstIdx === undefined ? {} : { aec3: { file: TAKE_AEC3, counter: "capture", ...stream(this.aec3, PROBE_RATE) } }),
        witness: { file: TAKE_WITNESS, counter: "witness" },
      },
      chirps: { startIdx: this.startIdx, endIdx: this.endIdx - CHIRP_SAMPLES },
      clockOffsetsNs: this.offsets.map(String),
      void: this.voidReasons(),
      ...this.notes,
    };
  }

  async write(extra: Record<string, unknown> = {}): Promise<{ void: string[] }> {
    await writeFile(join(this.dir, TAKE_REFERENCE), encodeWav({ samples: this.ren.samples(), sampleRate: PROBE_RATE }));
    await writeFile(join(this.dir, TAKE_MIC), encodeWav({ samples: this.cap.samples(), sampleRate: this.captureRate }));
    if (this.aec3.firstIdx !== undefined) await writeFile(join(this.dir, TAKE_AEC3), encodeWav({ samples: this.aec3.samples(), sampleRate: PROBE_RATE }));
    await appendFile(join(this.dir, TAKE_LOG), this.log.map((line) => `${line}\n`).join(""));
    const meta = { ...this.meta(), ...extra };
    await writeFile(join(this.dir, TAKE_META), `${JSON.stringify(meta, null, 2)}\n`);
    return { void: this.voidReasons() };
  }
}
