import { loadWhisperFeatures, smartTurnFeatures, type FeatureExtractor } from "./features.js";
import { loadOrtSession, type ScoreSession } from "./ort-session.js";

/** Smart Turn's own cut: a probability strictly above it is a finished turn. */
export const DEFAULT_THRESHOLD = 0.5;

export interface SmartTurnOptions {
  /** Path to a Smart Turn v3 ONNX file, e.g. `smart-turn-v3.2-cpu.onnx`. */
  modelPath: string;
  /** Defaults to transformers.js's Whisper extractor, an optional peer. */
  loadFeatures?: () => Promise<FeatureExtractor>;
  /** Defaults to an onnxruntime-node session, an optional peer. */
  loadSession?: (modelPath: string) => Promise<ScoreSession>;
  threshold?: number;
}

export interface TurnPrediction {
  /** The model's probability that the speaker has finished their turn. */
  probability: number;
  complete: boolean;
}

export interface TurnDetector {
  /** Scores the end of `samples16k` (mono, 16 kHz, float in [-1, 1]); only the last 8 s are read. */
  predict(samples16k: Float32Array): Promise<TurnPrediction>;
}

function checkThreshold(threshold: number): number {
  if (!(threshold >= 0 && threshold <= 1)) throw new RangeError(`threshold must be in [0, 1], got ${threshold}`);
  return threshold;
}

/** Loads the Smart Turn v3 classifier and its feature front end once, for many predictions. */
export async function smartTurn(options: SmartTurnOptions): Promise<TurnDetector> {
  const threshold = checkThreshold(options.threshold ?? DEFAULT_THRESHOLD);
  const [extract, score] = await Promise.all([
    (options.loadFeatures ?? (() => loadWhisperFeatures()))(),
    (options.loadSession ?? ((path: string) => loadOrtSession(path)))(options.modelPath),
  ]);
  return {
    async predict(samples16k) {
      const probability = await score(await smartTurnFeatures(samples16k, extract));
      if (!Number.isFinite(probability)) throw new Error(`model returned a non-finite probability: ${probability}`);
      return { probability, complete: probability > threshold };
    },
  };
}
