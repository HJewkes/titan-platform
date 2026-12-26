/**
 * Client for the native audio probe, a child process that runs full-duplex audio I/O and talks over its pipes.
 *
 * Framing, both directions: a u32 little-endian length L (the type byte plus the body), one ASCII type byte, then
 * the body. Control bodies are one JSON object. Audio bodies are a JSON line, optional space padding, a newline,
 * then float32 little-endian mono PCM. Down types: P play, G gain, S stop, C chirp, Q quit, K ping. Up types:
 * c cap (mic), r ren (what the speaker was handed), k clk (clock pair), e evt (events).
 *
 * Units: samples at 48 kHz; `idx` counts samples per stream from unit start, and a gap means dropped records. Host
 * times are nanosecond decimal strings on the mach_absolute_time base; `clk` pairs it with mach_continuous_time,
 * which is Node's hrtime base. Gain is a linear amplitude factor; commands take dB.
 */
import type { Readable, Writable } from "node:stream";
import { z } from "zod";

const DOWN = { play: "P", gain: "G", stop: "S", chirp: "C", quit: "Q", ping: "K" } as const;
const AUDIO_TYPES = new Set(["P", "c", "r"]);
const HEADER_BYTES = 4;
const NEWLINE = 0x0a;
// Nothing the probe sends comes near this; a larger length means the stream lost its framing.
const MAX_FRAME_BYTES = 64 * 1024 * 1024;

export const PROBE_RATE = 48_000;
/** The probe's chirp: 960 samples (20 ms), linear from 1 to 8 kHz, added to the render stream. */
export const CHIRP_SAMPLES = 960;

export type DownFrame =
  | { type: "play"; id: string; pcm: Float32Array }
  | { type: "gain"; db: number; rampMs: number }
  | { type: "stop"; rampMs: number }
  | { type: "chirp"; amp?: number }
  | { type: "quit" }
  | { type: "ping"; t: string };

const Ns = z.string().regex(/^\d+$/, "a host time is a decimal string of ns");
const StreamHeader = z.looseObject({ hostAbs: Ns, idx: z.number().int().nonnegative(), n: z.number().int().nonnegative(), tsFlags: z.number().int() });
const CapHeader = StreamHeader.extend({ status: z.number().int() });
const RenHeader = StreamHeader.extend({ replyId: z.string().nullable(), replyIdx: z.number().int().nullable(), gainStart: z.number(), gainEnd: z.number() });
const ClockPair = z.looseObject({ abs: Ns, cont: Ns, src: z.enum(["timer", "ping"]), t: z.unknown().optional() });
/** Every event carries `what`; the rest of its fields depend on it, and unknown `what` values are to be ignored. */
const ProbeEvent = z.looseObject({ what: z.string() });

type StreamHeader = z.infer<typeof StreamHeader>;
type CapHeader = z.infer<typeof CapHeader>;
type RenHeader = z.infer<typeof RenHeader>;
type ClockPair = z.infer<typeof ClockPair>;
export type ProbeEvent = z.infer<typeof ProbeEvent>;

export type UpFrame =
  | { type: "cap"; header: CapHeader; pcm: Float32Array }
  | { type: "ren"; header: RenHeader; pcm: Float32Array }
  | { type: "clk"; header: ClockPair }
  | { type: "evt"; header: ProbeEvent };

/** Encodes one frame; up types are accepted too, so a fake probe can speak the same codec. */
export function encodeFrame(typeByte: string, header: object, pcm?: Float32Array): Buffer {
  const json = Buffer.from(JSON.stringify(header), "utf8");
  if (!AUDIO_TYPES.has(typeByte)) return frameOf(typeByte, json);
  // Pad the JSON line so the PCM starts 4-byte aligned from the length field, as the probe does.
  const pad = (4 - ((HEADER_BYTES + 1 + json.length + 1) % 4)) % 4;
  const samples = pcm ?? new Float32Array(0);
  const pcmBytes = Buffer.alloc(samples.length * 4);
  samples.forEach((v, i) => pcmBytes.writeFloatLE(v, i * 4));
  return frameOf(typeByte, Buffer.concat([json, Buffer.alloc(pad, 0x20), Buffer.from([NEWLINE]), pcmBytes]));
}

function frameOf(typeByte: string, body: Buffer): Buffer {
  const head = Buffer.alloc(HEADER_BYTES + 1);
  head.writeUInt32LE(body.length + 1, 0);
  head.write(typeByte, HEADER_BYTES, "latin1");
  return Buffer.concat([head, body]);
}

export function encodeDown(frame: DownFrame): Buffer {
  const typeByte = DOWN[frame.type];
  switch (frame.type) {
    case "play":
      return encodeFrame(typeByte, { id: frame.id }, frame.pcm);
    case "gain":
      return encodeFrame(typeByte, { db: frame.db, rampMs: frame.rampMs });
    case "stop":
      return encodeFrame(typeByte, { rampMs: frame.rampMs });
    case "chirp":
      return encodeFrame(typeByte, frame.amp === undefined ? {} : { amp: frame.amp });
    case "ping":
      return encodeFrame(typeByte, { t: frame.t });
    case "quit":
      return encodeFrame(typeByte, {});
  }
}

/** One frame as it came off the wire: its type byte, JSON header and, for audio types, its PCM. */
export interface RawFrame {
  typeByte: string;
  header: unknown;
  pcm?: Float32Array;
}

function readPcm(bytes: Buffer): Float32Array {
  if (bytes.length % 4 !== 0) throw new Error(`audio frame PCM is ${bytes.length} bytes, not a multiple of 4`);
  const out = new Float32Array(bytes.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = bytes.readFloatLE(i * 4);
  return out;
}

function decodeBody(typeByte: string, body: Buffer): RawFrame {
  if (!AUDIO_TYPES.has(typeByte)) return { typeByte, header: JSON.parse(body.toString("utf8")) as unknown };
  const newline = body.indexOf(NEWLINE);
  if (newline < 0) throw new Error(`audio frame ${typeByte} has no header line`);
  return { typeByte, header: JSON.parse(body.subarray(0, newline).toString("utf8")) as unknown, pcm: readPcm(body.subarray(newline + 1)) };
}

/** Splits a byte stream into frames however the pipe chunks it: part of a frame, or several at once. */
export class FrameDecoder {
  private pending: Buffer<ArrayBufferLike> = Buffer.alloc(0);

  push(chunk: Buffer): RawFrame[] {
    this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
    const frames: RawFrame[] = [];
    while (this.pending.length >= HEADER_BYTES) {
      const length = this.pending.readUInt32LE(0);
      if (length < 1 || length > MAX_FRAME_BYTES) throw new Error(`probe frame length ${length} is out of range`);
      if (this.pending.length < HEADER_BYTES + length) break;
      const typeByte = String.fromCharCode(this.pending[HEADER_BYTES]!);
      frames.push(decodeBody(typeByte, this.pending.subarray(HEADER_BYTES + 1, HEADER_BYTES + length)));
      this.pending = this.pending.subarray(HEADER_BYTES + length);
    }
    return frames;
  }

  /** Bytes of an unfinished frame; non-zero when the stream ends means the last frame was cut. */
  get buffered(): number {
    return this.pending.length;
  }
}

function streamFrame<H extends StreamHeader>(type: string, header: H, pcm: Float32Array | undefined): { header: H; pcm: Float32Array } {
  const samples = pcm ?? new Float32Array(0);
  if (header.n !== samples.length) throw new Error(`${type} at idx ${header.idx} says n=${header.n} but carries ${samples.length} samples`);
  return { header, pcm: samples };
}

/** Types and checks a raw up frame (a stream header's sample count must match its PCM); unknown types give undefined. */
export function toUpFrame(raw: RawFrame): UpFrame | undefined {
  switch (raw.typeByte) {
    case "c":
      return { type: "cap", ...streamFrame("cap", CapHeader.parse(raw.header), raw.pcm) };
    case "r":
      return { type: "ren", ...streamFrame("ren", RenHeader.parse(raw.header), raw.pcm) };
    case "k":
      return { type: "clk", header: ClockPair.parse(raw.header) };
    case "e":
      return { type: "evt", header: ProbeEvent.parse(raw.header) };
    default:
      return undefined;
  }
}

/** Maps a probe host time onto Node's hrtime base with the latest clock pair. */
export function toHrtime(hostAbs: string, clock: Pick<ClockPair, "abs" | "cont">): bigint {
  return BigInt(hostAbs) + (BigInt(clock.cont) - BigInt(clock.abs));
}

/** A child process with piped stdio; the real one wraps `child_process.spawn`, tests pass a fake probe. */
export interface PipedChild {
  pid: number | undefined;
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
  /** Settles with the exit code when the process exits; rejects when it could not start. */
  done: Promise<number | null>;
  kill: () => void;
}

export type PipedSpawner = (command: string, args: readonly string[]) => PipedChild;

export interface ProbeClient {
  pid: number | undefined;
  send(frame: DownFrame): void;
  /** Up frames in arrival order; ends when the probe closes its stdout. */
  frames: AsyncIterable<UpFrame>;
  /** Sends quit and waits for the exit, killing the probe if it has not exited within `killAfterMs`. */
  close(killAfterMs?: number): Promise<number | null>;
  /** The last stderr lines, for error reports. */
  stderrTail(): string[];
}

const KILL_AFTER_MS = 2000;
const asError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));
const STDERR_TAIL = 10;

class FrameQueue implements AsyncIterable<UpFrame> {
  private readonly items: UpFrame[] = [];
  private waiter: (() => void) | undefined;
  private ended = false;
  private failure: Error | undefined;

  put(frame: UpFrame): void {
    this.items.push(frame);
    this.wake();
  }

  end(error?: Error): void {
    this.ended = true;
    this.failure ??= error;
    this.wake();
  }

  private wake(): void {
    const waiter = this.waiter;
    this.waiter = undefined;
    waiter?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<UpFrame> {
    for (;;) {
      const next = this.items.shift();
      if (next) yield next;
      else if (this.failure) throw this.failure;
      else if (this.ended) return;
      else await new Promise<void>((resolve) => (this.waiter = resolve));
    }
  }
}

function pipeFrames(child: PipedChild, queue: FrameQueue): void {
  const decoder = new FrameDecoder();
  child.stdout.on("data", (chunk: Buffer) => {
    try {
      for (const raw of decoder.push(chunk)) {
        const frame = toUpFrame(raw);
        if (frame) queue.put(frame);
      }
    } catch (error) {
      queue.end(asError(error));
      child.kill();
    }
  });
  child.stdout.on("end", () => queue.end(decoder.buffered > 0 ? new Error(`probe stdout ended inside a frame (${decoder.buffered} bytes)`) : undefined));
}

/** Spawns the probe and wraps its pipes; stderr is drained into a short tail so the child never blocks on it. */
export function startProbe(spawner: PipedSpawner, path: string, args: readonly string[]): ProbeClient {
  const child = spawner(path, args);
  const queue = new FrameQueue();
  let tail: string[] = [];
  child.stderr.on("data", (chunk: Buffer) => (tail = [...tail, ...chunk.toString("utf8").split("\n").filter((l) => l.trim() !== "")].slice(-STDERR_TAIL)));
  pipeFrames(child, queue);
  // Writing to a dead probe raises EPIPE here, and unheard it would end the process before the caller's cleanup. The
  // death itself is reported by the end of stdout and by `done`.
  child.stdin.on("error", () => undefined);
  child.done.catch((error: unknown) => queue.end(asError(error)));
  let closing: Promise<number | null> | undefined;
  const close = (killAfterMs = KILL_AFTER_MS): Promise<number | null> => {
    closing ??= quitThenKill(child, killAfterMs);
    return closing;
  };
  return { pid: child.pid, send: (frame) => child.stdin.write(encodeDown(frame)), frames: queue, close, stderrTail: () => tail };
}

async function quitThenKill(child: PipedChild, killAfterMs: number): Promise<number | null> {
  if (child.stdin.writable) {
    child.stdin.write(encodeDown({ type: "quit" }));
    child.stdin.end();
  }
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"timeout">((resolve) => (timer = setTimeout(() => resolve("timeout"), killAfterMs)));
  const outcome = await Promise.race([child.done.catch(() => null), timeout]);
  clearTimeout(timer);
  if (outcome !== "timeout") return outcome;
  child.kill();
  return child.done.catch(() => null);
}
