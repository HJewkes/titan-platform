import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { toInt16 } from "./dsp.js";

/** Mono float PCM; a 20 ms frame at 16 kHz is 320 samples. */
export interface AudioTrack {
  samples: Float32Array;
  sampleRate: number;
}

export interface VideoFrame {
  t_us: number;
  width: number;
  height: number;
  /** One grey byte per pixel. */
  data: Uint8Array;
}

export interface PaceTracks {
  audio?: AudioTrack;
  video?: readonly VideoFrame[];
}

export type MediaFrame =
  | { kind: "audio"; t_us: number; samples: Float32Array; sampleRate: number; tail: boolean }
  | ({ kind: "video" } & VideoFrame);

/** A frame as delivered: `lateness_ns` is how far after its schedule it went out. */
export type PacedFrame = MediaFrame & { index: number; scheduled_ns: bigint; host_ns: bigint; lateness_ns: bigint };

/** Monotonic nanoseconds, the shape of `process.hrtime.bigint`. */
export type Clock = () => bigint;
export type Sleep = (ns: bigint) => Promise<void>;

export interface PaceOptions {
  frameUs?: number;
  /** Silence appended after the audio so an endpointer sees the speaker stop; default 1.5 s. */
  tailSilenceUs?: number;
  clock?: Clock;
  sleep?: Sleep;
  /** `false` delivers frames as fast as the consumer takes them, for CI. */
  realtime?: boolean;
}

const DEFAULT_FRAME_US = 20_000;
const DEFAULT_TAIL_US = 1_500_000;

export const hrtimeClock: Clock = () => process.hrtime.bigint();
export const timerSleep: Sleep = (ns) => delay(Number(ns) / 1e6);

/** Splits audio into fixed frames, zero-pads the last one, and appends `tailUs` of silent frames. */
export function audioFrames(track: AudioTrack, frameUs: number, tailUs: number): MediaFrame[] {
  const size = (track.sampleRate * frameUs) / 1_000_000;
  if (!Number.isInteger(size)) throw new Error(`frameUs ${frameUs} is not a whole number of samples at ${track.sampleRate} Hz`);
  const speechFrames = Math.ceil(track.samples.length / size);
  const total = speechFrames + Math.ceil(tailUs / frameUs);
  const frames: MediaFrame[] = [];
  for (let i = 0; i < total; i++) {
    const samples = new Float32Array(size);
    if (i < speechFrames) samples.set(track.samples.subarray(i * size, (i + 1) * size));
    frames.push({ kind: "audio", t_us: i * frameUs, samples, sampleRate: track.sampleRate, tail: i >= speechFrames });
  }
  return frames;
}

/** All frames of all tracks in `t_us` order; on a tie audio goes first, since the sort is stable. */
export function mergeTracks(tracks: PaceTracks, frameUs: number, tailUs: number): MediaFrame[] {
  const audio = tracks.audio ? audioFrames(tracks.audio, frameUs, tailUs) : [];
  const video = (tracks.video ?? []).map((frame): MediaFrame => ({ kind: "video", ...frame }));
  return [...audio, ...video].sort((a, b) => a.t_us - b.t_us);
}

/**
 * Yields merged frames, each scheduled at `start + t_us` from the run start rather than from
 * the previous wake, so a late sleep delays one frame and never accumulates into drift.
 */
export async function* paceFrames(tracks: PaceTracks, options: PaceOptions = {}): AsyncGenerator<PacedFrame> {
  const { clock = hrtimeClock, sleep = timerSleep, realtime = true } = options;
  const frames = mergeTracks(tracks, options.frameUs ?? DEFAULT_FRAME_US, options.tailSilenceUs ?? DEFAULT_TAIL_US);
  const start = clock();
  for (const [index, frame] of frames.entries()) {
    const scheduled = start + BigInt(frame.t_us) * 1000n;
    if (realtime) {
      const wait = scheduled - clock();
      if (wait > 0n) await sleep(wait);
    }
    const host_ns = clock();
    const lateness_ns = realtime ? host_ns - scheduled : 0n;
    yield { ...frame, index, scheduled_ns: realtime ? scheduled : host_ns, host_ns, lateness_ns };
  }
}

/** The audio frames of `frames` as a byte stream of int16 little-endian mono PCM; video is skipped. */
export function pcmReadable(frames: AsyncIterable<MediaFrame>): Readable {
  async function* bytes(): AsyncGenerator<Buffer> {
    for await (const frame of frames) {
      if (frame.kind !== "audio") continue;
      const pcm = toInt16(frame.samples);
      const out = Buffer.alloc(pcm.length * 2);
      pcm.forEach((sample, i) => out.writeInt16LE(sample, i * 2));
      yield out;
    }
  }
  return Readable.from(bytes(), { objectMode: false });
}
