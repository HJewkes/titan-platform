// Silero VAD v4 speech-probability gate for the STT listener.
//
// `process()` is ASYNC (returns Promise<number>). onnxruntime-node's
// `InferenceSession.run()` is the only inference entry point and it is async —
// there is no synchronous run() — so a sync `process()` is not achievable. The
// segmenter/listener awaits each frame.
//
// Model contract (introspected from silero_vad.onnx, v4 LSTM):
//   inputs : input float32 [1,N], sr int64 scalar (=16000), h float32 [2,1,64],
//            c float32 [2,1,64]
//   outputs: output float32 [1,1] (speech prob), hn/cn float32 [2,1,64]
// Each call threads h/c → hn/cn to carry the recurrent LSTM state forward.

import type * as Ort from 'onnxruntime-node';

export const VAD_FRAME_SAMPLES = 512;

// Silero v4 LSTM state is [2,1,64] for both h and c.
const STATE_LEN = 2 * 1 * 64;
const SAMPLE_RATE = 16000;

export interface Vad {
  /** Returns speech probability [0,1]; maintains recurrent h/c state. */
  process(frame: Int16Array): Promise<number>;
  /** Zero the h/c recurrent state. */
  reset(): void;
}

export function createSileroVad(opts: { modelPath: string }): Vad {
  const { modelPath } = opts;
  const ensureSession = lazySession(modelPath);
  let h = new Float32Array(STATE_LEN);
  let c = new Float32Array(STATE_LEN);

  return {
    async process(frame: Int16Array): Promise<number> {
      if (frame.length !== VAD_FRAME_SAMPLES) {
        throw new Error(`VAD frame must be ${VAD_FRAME_SAMPLES} samples, got ${frame.length}`);
      }
      const { ort, session } = await ensureSession();
      const feeds = buildFeeds(ort, int16ToFloat32(frame), h, c);
      const out = await session.run(feeds);
      // Copy out of the tensor buffers so the next run's feeds own their memory.
      h = new Float32Array(floatData(out.hn));
      c = new Float32Array(floatData(out.cn));
      return floatData(out.output)[0];
    },
    reset(): void {
      h = new Float32Array(STATE_LEN);
      c = new Float32Array(STATE_LEN);
    },
  };
}

// Lazy: import the native module on first frame, not at module load, so a
// missing onnxruntime-node binary surfaces at process() time. Linux CI
// imports this module without ever running it.
function lazySession(
  modelPath: string,
): () => Promise<{ ort: typeof Ort; session: Ort.InferenceSession }> {
  let loaded: { ort: typeof Ort; session: Promise<Ort.InferenceSession> } | null = null;
  return async () => {
    if (loaded === null) {
      const ort = await import('onnxruntime-node');
      loaded = { ort, session: ort.InferenceSession.create(modelPath) };
    }
    return { ort: loaded.ort, session: await loaded.session };
  };
}

// Every Silero v4 output is float32; the check narrows ORT's tensor data union without a cast.
function floatData(tensor: Ort.Tensor): Float32Array {
  if (!(tensor.data instanceof Float32Array)) {
    throw new Error(`Silero v4 output must be float32, got ${tensor.type}`);
  }
  return tensor.data;
}

/** int16 PCM → float32 normalized to [-1,1) by the full-scale 32768 divisor. */
function int16ToFloat32(frame: Int16Array): Float32Array {
  const out = new Float32Array(frame.length);
  for (let i = 0; i < frame.length; i += 1) {
    out[i] = frame[i] / 32768;
  }
  return out;
}

function buildFeeds(
  ort: typeof Ort,
  audio: Float32Array,
  h: Float32Array,
  c: Float32Array,
): Record<string, Ort.Tensor> {
  return {
    input: new ort.Tensor('float32', audio, [1, audio.length]),
    sr: new ort.Tensor('int64', BigInt64Array.from([BigInt(SAMPLE_RATE)]), []),
    h: new ort.Tensor('float32', h, [2, 1, 64]),
    c: new ort.Tensor('float32', c, [2, 1, 64]),
  };
}
