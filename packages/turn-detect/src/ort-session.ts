import { FRAMES, MEL_BINS } from "./features.js";
import { importPeer, loadOptionalPeer, missingPeerMessage, type ModuleImporter } from "./peer-loader.js";

const ORT_PEER = "onnxruntime-node";
const FEATURE = "smartTurn";
const INPUT_NAME = "input_features";

/** Runs the classifier on one feature block and returns its completion probability (the graph ends in a sigmoid). */
export type ScoreSession = (features: Float32Array) => Promise<number>;

interface OrtTensor {
  data: unknown;
}
interface OrtSession {
  outputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensor | undefined>>;
}
interface OrtModule {
  InferenceSession: { create(path: string, options: Record<string, unknown>): Promise<OrtSession> };
  Tensor: new (type: "float32", data: Float32Array, dims: readonly number[]) => unknown;
}

// The peer is untyped here; the smoke test runs the real module against these two members.
function isOrtModule(mod: Record<string, unknown>): mod is Record<string, unknown> & OrtModule {
  return typeof mod.InferenceSession === "function" && typeof mod.Tensor === "function";
}

/** An onnxruntime-node session with the options of Smart Turn's `build_session`. */
export async function loadOrtSession(modelPath: string, importModule: ModuleImporter = importPeer): Promise<ScoreSession> {
  const mod = await loadOptionalPeer(importModule, ORT_PEER, FEATURE);
  if (!isOrtModule(mod)) throw new Error(missingPeerMessage(ORT_PEER, FEATURE));
  const session = await mod.InferenceSession.create(modelPath, {
    executionMode: "sequential",
    interOpNumThreads: 1,
    graphOptimizationLevel: "all",
  });
  const [outputName] = session.outputNames;
  if (outputName === undefined) throw new Error(`${modelPath} has no outputs`);
  return async (features) => {
    const input = new mod.Tensor("float32", features, [1, MEL_BINS, FRAMES]);
    const output = (await session.run({ [INPUT_NAME]: input }))[outputName];
    if (!(output?.data instanceof Float32Array) || output.data.length < 1) {
      throw new Error(`${modelPath}: output ${outputName} is not a float32 tensor`);
    }
    return output.data[0] ?? Number.NaN;
  };
}
