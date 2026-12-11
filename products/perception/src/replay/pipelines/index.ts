import type { Emit, ReplayPipeline } from "@titan-design/media-replay";
import { whisperStt } from "@titan-design/speech-stt";
import { batchWhisper } from "./batch-whisper.js";
import { energyEndpointer, type EnergyEndpointerOptions } from "./energy-endpointer.js";
import { loadSherpaStt } from "./sherpa-stt.js";
import { sttContext } from "./stt-common.js";
import { loadWhisper } from "./whisper-server.js";

export interface PipelineOptions {
  /** Where the Whisper weights are cached; the runtime's default when unset. */
  modelCache?: string;
  whisperModel?: string;
  /** One row of the product's `bench/pipelines.json`, as each pipeline reads it. */
  params?: Record<string, unknown>;
}

/** A pipeline under test: a fresh instance per clip, and one teardown for the run. */
export interface LoadedPipeline {
  create: (emit: Emit) => ReplayPipeline;
  dispose: () => Promise<void>;
  /** Sidecar processes whose CPU and RSS the resource sampler reads. */
  childPids?: () => readonly number[];
}

const noDispose = (): Promise<void> => Promise.resolve();

function energyParams(params: PipelineOptions["params"] = {}): EnergyEndpointerOptions {
  const { thresholdDbfs, silenceUs } = params;
  return { ...(typeof thresholdDbfs === "number" ? { thresholdDbfs } : {}), ...(typeof silenceUs === "number" ? { silenceUs } : {}) };
}

const PIPELINES: Record<string, (options: PipelineOptions) => LoadedPipeline> = {
  "energy-endpointer": (options) => ({ create: energyEndpointer(energyParams(options.params)), dispose: noDispose }),
  "batch-whisper": (options) => {
    const stt = whisperStt({
      tokenLogprobs: false,
      ...(options.whisperModel === undefined ? {} : { model: options.whisperModel }),
      ...(options.modelCache === undefined ? {} : { cacheDir: options.modelCache }),
    });
    return { create: batchWhisper(stt), dispose: () => stt.dispose() };
  },
  "sherpa-stt": (options) => loadSherpaStt(options.params ?? {}, sttContext(process.env)),
  "whisper-server": (options) => loadWhisper(options.params ?? {}, sttContext(process.env)),
};

export const pipelineNames = (): string[] => Object.keys(PIPELINES);

export function loadPipeline(name: string, options: PipelineOptions = {}): LoadedPipeline {
  const make = PIPELINES[name];
  if (!make) throw new Error(`unknown pipeline ${name}; known: ${pipelineNames().join(", ")}`);
  return make(options);
}
