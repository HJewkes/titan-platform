import type { Emit, PacedFrame, ReplayPipeline } from "@titan-design/media-replay";

export interface EnergyEndpointerOptions {
  /** A frame is speech when its RMS is at or above this, in dBFS. */
  thresholdDbfs?: number;
  /** Silence after speech that closes a turn. */
  silenceUs?: number;
}

/** A closed speech segment: from its first loud frame to the end of its last one. */
interface Segment {
  t0_us: number;
  t1_us: number;
  samples: Float32Array;
  sampleRate: number;
}

type AudioFrame = Extract<PacedFrame, { kind: "audio" }>;

const DEFAULT_THRESHOLD_DBFS = -40;
const DEFAULT_SILENCE_US = 700_000;

function rmsDbfs(samples: Float32Array): number {
  let sum = 0;
  for (const s of samples) sum += s * s;
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  return rms === 0 ? Number.NEGATIVE_INFINITY : 20 * Math.log10(rms);
}

/**
 * The harness's own deterministic fixture: an RMS gate that emits `vad` when speech starts and
 * `endpoint` once `silenceUs` of quiet follows it. `onSegment` sees each closed segment's audio.
 */
export function energyEndpointer(options: EnergyEndpointerOptions = {}, onSegment?: (segment: Segment) => void | Promise<void>) {
  const threshold = options.thresholdDbfs ?? DEFAULT_THRESHOLD_DBFS;
  const silenceUs = options.silenceUs ?? DEFAULT_SILENCE_US;
  return (emit: Emit): ReplayPipeline => {
    let open: { t0_us: number; t1_us: number; chunks: Float32Array[]; sampleRate: number } | undefined;
    const close = async () => {
      if (!open) return;
      const segment = { t0_us: open.t0_us, t1_us: open.t1_us, samples: concat(open.chunks), sampleRate: open.sampleRate };
      open = undefined;
      emit("endpoint", { segment_t0_us: segment.t0_us, segment_t1_us: segment.t1_us });
      await onSegment?.(segment);
    };
    const push = async (frame: AudioFrame) => {
      const frameEnd = frame.t_us + (frame.samples.length * 1_000_000) / frame.sampleRate;
      const loud = rmsDbfs(frame.samples) >= threshold;
      if (loud && !open) {
        open = { t0_us: frame.t_us, t1_us: frameEnd, chunks: [], sampleRate: frame.sampleRate };
        emit("vad", { state: "speech" });
      }
      if (!open) return;
      open.chunks.push(frame.samples);
      if (loud) open.t1_us = frameEnd;
      else if (frameEnd - open.t1_us >= silenceUs) await close();
    };
    return { push: (frame) => (frame.kind === "audio" ? push(frame) : undefined), flush: close };
  };
}

function concat(chunks: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
