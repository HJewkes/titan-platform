import { importSherpa, loadSherpa, type ModuleImporter } from "./sherpa-loader.js";

export interface SpeakerEmbedderOptions {
  /** A sherpa-onnx speaker embedding model, such as a WeSpeaker or 3D-Speaker `.onnx` export. */
  modelPath: string;
  sampleRate?: number;
  numThreads?: number;
  importModule?: ModuleImporter;
}

export interface SpeakerEmbedder {
  readonly dim: number;
  /** One embedding for a whole utterance (mono float in [-1, 1] at `sampleRate`). */
  embed(samples: Float32Array): Float32Array;
}

const FEATURE = "speakerEmbedder";

/** Opens a speaker embedding model over sherpa-onnx-node. */
export async function speakerEmbedder(options: SpeakerEmbedderOptions): Promise<SpeakerEmbedder> {
  const sherpa = await loadSherpa(options.importModule ?? importSherpa, FEATURE);
  const extractor = new sherpa.SpeakerEmbeddingExtractor({
    model: options.modelPath,
    numThreads: options.numThreads ?? 1,
    provider: "cpu",
    debug: 0,
  });
  const sampleRate = options.sampleRate ?? 16_000;
  return {
    dim: extractor.dim,
    embed(samples) {
      const stream = extractor.createStream();
      stream.acceptWaveform({ samples, sampleRate });
      stream.inputFinished();
      if (!extractor.isReady(stream)) throw new Error(`${FEATURE}: the utterance is too short to embed`);
      // A copy, not a view on the addon's buffer, so the embedding outlives the stream.
      return Float32Array.from(extractor.compute(stream, false));
    },
  };
}
