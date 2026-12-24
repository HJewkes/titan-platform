import { importPeer, loadOptionalPeer, missingPeerMessage, type ModuleImporter } from "./peer-loader.js";

export const SAMPLE_RATE = 16_000;
export const WINDOW_SECONDS = 8;
export const WINDOW_SAMPLES = SAMPLE_RATE * WINDOW_SECONDS;
export const MEL_BINS = 80;
const HOP_LENGTH = 160;
export const FRAMES = WINDOW_SAMPLES / HOP_LENGTH;
// The epsilon of transformers' Python `zero_mean_unit_var_norm`, which `do_normalize=True` applies.
const NORM_EPSILON = 1e-7;

const TRANSFORMERS_PEER = "@huggingface/transformers";
const FEATURE = "smartTurn features";

/** Turns exactly one window of 16 kHz samples into `MEL_BINS * FRAMES` log-mel values, bin-major. */
export type FeatureExtractor = (window: Float32Array) => Promise<Float32Array>;

/** The last 8 s of the input; a shorter input is left-padded with zeros so the speech ends at the window's end. */
export function lastWindow(samples: Float32Array): Float32Array {
  if (samples.length >= WINDOW_SAMPLES) return samples.slice(samples.length - WINDOW_SAMPLES);
  const window = new Float32Array(WINDOW_SAMPLES);
  window.set(samples, WINDOW_SAMPLES - samples.length);
  return window;
}

/** Zero mean and unit variance over the whole padded window, padding included, as the Python extractor does. */
export function zeroMeanUnitVar(window: Float32Array): Float32Array {
  let sum = 0;
  for (const x of window) sum += x;
  const mean = sum / window.length;
  let squares = 0;
  for (const x of window) squares += (x - mean) ** 2;
  const scale = 1 / Math.sqrt(squares / window.length + NORM_EPSILON);
  return window.map((x) => (x - mean) * scale);
}

/** The model's input for one prediction: window, then normalise, then log-mel. */
export async function smartTurnFeatures(samples16k: Float32Array, extract: FeatureExtractor): Promise<Float32Array> {
  const features = await extract(zeroMeanUnitVar(lastWindow(samples16k)));
  if (features.length !== MEL_BINS * FRAMES) {
    throw new Error(`feature extractor gave ${features.length} values, expected ${MEL_BINS} x ${FRAMES}`);
  }
  return features;
}

interface ExtractorOutput {
  input_features: { data: unknown };
}
type WhisperExtractor = (waveform: Float32Array) => Promise<ExtractorOutput>;
type WhisperExtractorClass = new (config: Record<string, unknown>) => WhisperExtractor;

// The peer's class is untyped here; its output shape is checked on every call and by the smoke test.
function isExtractorClass(value: unknown): value is WhisperExtractorClass {
  return typeof value === "function";
}

/** transformers.js's Whisper log-mel front end, configured as Smart Turn's `WhisperFeatureExtractor(chunk_length=8)`. */
export async function loadWhisperFeatures(importModule: ModuleImporter = importPeer): Promise<FeatureExtractor> {
  const { WhisperFeatureExtractor } = await loadOptionalPeer(importModule, TRANSFORMERS_PEER, FEATURE);
  if (!isExtractorClass(WhisperFeatureExtractor)) throw new Error(missingPeerMessage(TRANSFORMERS_PEER, FEATURE));
  const extractor = new WhisperFeatureExtractor({
    feature_size: MEL_BINS,
    sampling_rate: SAMPLE_RATE,
    hop_length: HOP_LENGTH,
    chunk_length: WINDOW_SECONDS,
    n_fft: 400,
    n_samples: WINDOW_SAMPLES,
    nb_max_frames: FRAMES,
    padding_value: 0,
  });
  return async (window) => {
    const { input_features } = await extractor(window);
    if (!(input_features.data instanceof Float32Array)) throw new Error("feature extractor did not return float32 data");
    return input_features.data;
  };
}
