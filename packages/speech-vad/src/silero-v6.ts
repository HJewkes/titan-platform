// Silero VAD v6.3 speech-probability session, the v5+ graph.
//
// Model contract (upstream OnnxWrapper at tag v6.3, src/silero_vad/utils_vad.py, and silero_vad.onnx):
//   inputs : input float32 [1, 64 + 512], state float32 [2,1,128], sr int64 scalar (=16000)
//   outputs: output float32 [1,1] (speech prob), stateN float32 [2,1,128]
// Unlike v4, each model input is prefixed by the last 64 samples the previous call fed it, so the
// graph sees across the frame boundary. Dropping that context leaves the model runnable but less
// accurate, which no shape check catches.

import type * as Ort from "onnxruntime-node";

import { VAD_FRAME_SAMPLES, type Vad } from "./silero-v4.js";

const V6_CONTEXT_SAMPLES = 64;

const STATE_DIMS = [2, 1, 128];
const STATE_LEN = 2 * 1 * 128;
const SAMPLE_RATE = 16000;

export function createSileroVadV6(opts: { modelPath: string }): Vad {
  const ensureSession = lazySession(opts.modelPath);
  let state = new Float32Array(STATE_LEN);
  let context = new Float32Array(V6_CONTEXT_SAMPLES);

  return {
    async process(frame: Int16Array): Promise<number> {
      if (frame.length !== VAD_FRAME_SAMPLES) {
        throw new Error(`VAD frame must be ${VAD_FRAME_SAMPLES} samples, got ${frame.length}`);
      }
      const { ort, session } = await ensureSession();
      const input = withContext(context, frame);
      const out = await session.run(buildFeeds(ort, input, state));
      // Copy out of the tensor buffer so the next run's feeds own their memory.
      state = new Float32Array(floatData(out.stateN));
      context = input.slice(input.length - V6_CONTEXT_SAMPLES);
      return floatData(out.output)[0];
    },
    reset(): void {
      state = new Float32Array(STATE_LEN);
      context = new Float32Array(V6_CONTEXT_SAMPLES);
    },
  };
}

/** The carried context followed by the frame, int16 scaled to [-1,1) by the full-scale 32768 divisor. */
function withContext(context: Float32Array, frame: Int16Array): Float32Array {
  const out = new Float32Array(context.length + frame.length);
  out.set(context);
  for (let i = 0; i < frame.length; i += 1) {
    out[context.length + i] = frame[i] / 32768;
  }
  return out;
}

// Lazy for the same reason as v4: a missing native binary or model surfaces at process(), not at import.
function lazySession(
  modelPath: string,
): () => Promise<{ ort: typeof Ort; session: Ort.InferenceSession }> {
  let loaded: { ort: typeof Ort; session: Promise<Ort.InferenceSession> } | null = null;
  return async () => {
    if (loaded === null) {
      const ort = await import("onnxruntime-node");
      loaded = { ort, session: ort.InferenceSession.create(modelPath) };
    }
    return { ort: loaded.ort, session: await loaded.session };
  };
}

function floatData(tensor: Ort.Tensor): Float32Array {
  if (!(tensor.data instanceof Float32Array)) {
    throw new Error(`Silero v6 output must be float32, got ${tensor.type}`);
  }
  return tensor.data;
}

function buildFeeds(ort: typeof Ort, input: Float32Array, state: Float32Array): Record<string, Ort.Tensor> {
  return {
    input: new ort.Tensor("float32", input, [1, input.length]),
    state: new ort.Tensor("float32", state, STATE_DIMS),
    sr: new ort.Tensor("int64", BigInt64Array.from([BigInt(SAMPLE_RATE)]), []),
  };
}
