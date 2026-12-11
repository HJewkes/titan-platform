import type { Emit, ReplayPipeline } from "@titan-design/media-replay";
import { whisperStt } from "@titan-design/speech-stt";
import { clipSamples } from "../../bench/speaker.js";
import { modelDir } from "../../bench/models.js";
import { readManifest } from "../../corpus/manifest.js";
import { corpusRoot, defaultManifestPath } from "../../paths.js";
import { loadAlwaysListening, type EnrolClips } from "./always-listening.js";
import { batchWhisper } from "./batch-whisper.js";
import { energyEndpointer, type EnergyEndpointerOptions } from "./energy-endpointer.js";
import { loadKws } from "./kws.js";
import { loadTextKeyword } from "./text-keyword.js";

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

/** Enrolment clips come from the product's own manifest and the corpus root in the environment. */
const enrolFromCorpus: EnrolClips = async (ids) => {
  const clips = readManifest(defaultManifestPath()).clips;
  const read = clipSamples(corpusRoot({ env: process.env }));
  return Promise.all(ids.map((id) => {
    const clip = clips.find((c) => c.id === id);
    if (!clip) throw new Error(`no enrolment clip ${id} in the manifest`);
    return read(clip);
  }));
};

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
  "always-listening": (options) => loadAlwaysListening(options.params, modelDir(process.env), enrolFromCorpus),
  kws: (options) => loadKws(options.params, modelDir(process.env)),
  "text-keyword": (options) => loadTextKeyword(options.params, modelDir(process.env)),
};

export const pipelineNames = (): string[] => Object.keys(PIPELINES);

export function loadPipeline(name: string, options: PipelineOptions = {}): LoadedPipeline {
  const make = PIPELINES[name];
  if (!make) throw new Error(`unknown pipeline ${name}; known: ${pipelineNames().join(", ")}`);
  return make(options);
}
