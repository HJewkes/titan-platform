import type { Emit, ReplayPipeline } from "@titan-design/media-replay";
import { whisperStt } from "@titan-design/speech-stt";
import { smartTurn, type TurnDetector } from "@titan-design/turn-detect";
import { batchWhisper } from "./batch-whisper.js";
import { energyEndpointer, type EnergyEndpointerOptions } from "./energy-endpointer.js";
import { parseSilenceTimerParams, silenceTimer } from "./silence-timer.js";
import { benchModelPath, benchSileroVad, parseSileroParams, sileroPipeline } from "./silero.js";
import { parseSmartTurnParams, smartTurnPipeline } from "./smart-turn.js";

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
  "silence-timer": (options) => {
    const params = parseSilenceTimerParams(options.params);
    return { create: silenceTimer(benchSileroVad("v6.3"), params), dispose: noDispose };
  },
  silero: (options) => {
    const params = parseSileroParams(options.params);
    return { create: sileroPipeline(benchSileroVad(params.version), params), dispose: noDispose };
  },
  "smart-turn": (options) => {
    const params = parseSmartTurnParams(options.params);
    const modelPath = benchModelPath("smart-turn-v3.2-cpu");
    let detector: Promise<TurnDetector> | undefined;
    const deps = { vad: benchSileroVad("v6.3"), detector: () => (detector ??= smartTurn({ modelPath, threshold: params.threshold })) };
    return { create: smartTurnPipeline(deps, params), dispose: noDispose };
  },
};

export const pipelineNames = (): string[] => Object.keys(PIPELINES);

export function loadPipeline(name: string, options: PipelineOptions = {}): LoadedPipeline {
  const make = PIPELINES[name];
  if (!make) throw new Error(`unknown pipeline ${name}; known: ${pipelineNames().join(", ")}`);
  return make(options);
}
