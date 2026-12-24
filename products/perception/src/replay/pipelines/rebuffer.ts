import { toInt16 } from "@titan-design/media-replay";

/** Silero's frame at 16 kHz; the harness hands out 20 ms (320-sample) frames. */
export const VAD_CHUNK_SAMPLES = 512;
const VAD_SAMPLE_RATE = 16_000;

export interface VadChunk {
  /** Clip time just past the chunk's last sample. */
  endUs: number;
  pcm: Int16Array;
}

interface AudioInput {
  t_us: number;
  samples: Float32Array;
  sampleRate: number;
}

/**
 * Regroups harness audio frames into fixed VAD chunks, carrying the remainder to the next frame.
 * Chunk times come from a sample count since the first frame, so they never drift off the clip.
 */
export function rebuffer(chunkSamples = VAD_CHUNK_SAMPLES): { push: (frame: AudioInput) => VadChunk[] } {
  const pending = new Float32Array(chunkSamples);
  let filled = 0;
  let originUs: number | undefined;
  let emitted = 0;
  return {
    push(frame) {
      if (frame.sampleRate !== VAD_SAMPLE_RATE) throw new Error(`VAD audio must be ${VAD_SAMPLE_RATE} Hz, got ${frame.sampleRate}`);
      originUs ??= frame.t_us;
      const out: VadChunk[] = [];
      for (let read = 0; read < frame.samples.length; ) {
        const take = Math.min(chunkSamples - filled, frame.samples.length - read);
        pending.set(frame.samples.subarray(read, read + take), filled);
        filled += take;
        read += take;
        if (filled < chunkSamples) break;
        emitted += chunkSamples;
        out.push({ endUs: originUs + (emitted * 1_000_000) / VAD_SAMPLE_RATE, pcm: toInt16(pending) });
        filled = 0;
      }
      return out;
    },
  };
}
