const SHERPA_PEER = "sherpa-onnx-node";

export type ModuleImporter = (name: string) => Promise<unknown>;

export interface SherpaWaveform {
  samples: Float32Array;
  sampleRate: number;
}

export interface SherpaStream {
  acceptWaveform(wave: SherpaWaveform): void;
  inputFinished(): void;
}

export interface SherpaKeywordResult {
  keyword: string;
  start_time: number;
  tokens: string[];
}

export interface SherpaKeywordSpotter {
  createStream(): SherpaStream;
  isReady(stream: SherpaStream): boolean;
  decode(stream: SherpaStream): void;
  reset(stream: SherpaStream): void;
  getResult(stream: SherpaStream): SherpaKeywordResult;
}

export interface SherpaSpeakerExtractor {
  readonly dim: number;
  createStream(): SherpaStream;
  isReady(stream: SherpaStream): boolean;
  compute(stream: SherpaStream, enableExternalBuffer?: boolean): Float32Array;
}

/** The slice of the addon this package drives; tests pass a fake with the same shape. */
export interface SherpaModule {
  KeywordSpotter: new (config: Record<string, unknown>) => SherpaKeywordSpotter;
  SpeakerEmbeddingExtractor: new (config: Record<string, unknown>) => SherpaSpeakerExtractor;
}

export const importSherpa: ModuleImporter = (name) => import(name);

function missingPeerMessage(feature: string): string {
  return `${SHERPA_PEER} is not installed; run \`npm i ${SHERPA_PEER}\` to use ${feature}`;
}

function isSherpaModule(mod: unknown): mod is SherpaModule {
  if (typeof mod !== "object" || mod === null) return false;
  return typeof Reflect.get(mod, "KeywordSpotter") === "function" && typeof Reflect.get(mod, "SpeakerEmbeddingExtractor") === "function";
}

// The addon is CommonJS, so a dynamic import puts its exports on `default`.
function commonJsExports(mod: unknown): unknown {
  if (isSherpaModule(mod)) return mod;
  return typeof mod === "object" && mod !== null ? Reflect.get(mod, "default") : undefined;
}

/** Imports the optional native peer only when a model is opened, so the package imports where the addon is absent. */
export async function loadSherpa(importModule: ModuleImporter, feature: string): Promise<SherpaModule> {
  let mod: unknown;
  try {
    mod = await importModule(SHERPA_PEER);
  } catch (err) {
    throw new Error(missingPeerMessage(feature), { cause: err });
  }
  const exports = commonJsExports(mod);
  if (!isSherpaModule(exports)) throw new Error(missingPeerMessage(feature));
  return exports;
}
