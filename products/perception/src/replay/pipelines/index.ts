import type { Emit, ReplayPipeline } from "@titan-design/media-replay";
import { whisperStt } from "@titan-design/speech-stt";
import { batchWhisper } from "./batch-whisper.js";
import { energyEndpointer } from "./energy-endpointer.js";

export interface PipelineOptions {
  /** Where the Whisper weights are cached; the runtime's default when unset. */
  modelCache?: string;
  whisperModel?: string;
}

/** A pipeline under test: a fresh instance per clip, and one teardown for the run. */
export interface LoadedPipeline {
  create: (emit: Emit) => ReplayPipeline;
  dispose: () => Promise<void>;
}

const noDispose = (): Promise<void> => Promise.resolve();

const PIPELINES: Record<string, (options: PipelineOptions) => LoadedPipeline> = {
  "energy-endpointer": () => ({ create: energyEndpointer(), dispose: noDispose }),
  "batch-whisper": (options) => {
    const stt = whisperStt({
      tokenLogprobs: false,
      ...(options.whisperModel === undefined ? {} : { model: options.whisperModel }),
      ...(options.modelCache === undefined ? {} : { cacheDir: options.modelCache }),
    });
    return { create: batchWhisper(stt), dispose: () => stt.dispose() };
  },
};

export const pipelineNames = (): string[] => Object.keys(PIPELINES);

export function loadPipeline(name: string, options: PipelineOptions = {}): LoadedPipeline {
  const make = PIPELINES[name];
  if (!make) throw new Error(`unknown pipeline ${name}; known: ${pipelineNames().join(", ")}`);
  return make(options);
}
