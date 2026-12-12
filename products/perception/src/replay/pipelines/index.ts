import type { Clip, Emit, ReplayPipeline } from "@titan-design/media-replay";
import { whisperStt } from "@titan-design/speech-stt";
import { clipSamples } from "../../bench/speaker.js";
import { modelDir } from "../../bench/models.js";
import { readManifest } from "../../corpus/manifest.js";
import { corpusRoot, defaultManifestPath } from "../../paths.js";
import { loadAlwaysListening, speechSpan, type GateClips } from "./always-listening.js";
import { loadAppleBatch } from "./apple-batch.js";
import { batchWhisper } from "./batch-whisper.js";
import { energyEndpointer, type EnergyEndpointerOptions } from "./energy-endpointer.js";
import { loadKws } from "./kws.js";
import { loadMoonshine } from "./moonshine.js";
import { loadSherpaStt } from "./sherpa-stt.js";
import { parseSilenceTimerParams, silenceTimer } from "./silence-timer.js";
import { benchModelPath, benchSileroVad, parseSileroParams, sileroPipeline } from "./silero.js";
import { parseSmartTurnParams, smartTurnPipeline } from "./smart-turn.js";
import { startSmartTurnProcess } from "./smart-turn-process.js";
import { sttContext } from "./stt-common.js";
import { loadTextKeyword } from "./text-keyword.js";
import { loadWhisper } from "./whisper-server.js";

export interface PipelineOptions {
  /** Where the Whisper weights are cached; the runtime's default when unset. */
  modelCache?: string;
  whisperModel?: string;
  /** One row of the product's `bench/pipelines.json`, as each pipeline reads it. */
  params?: Record<string, unknown>;
  /** Frames paced at real time; a pipeline whose model runs off the frame thread waits on it only when unset. */
  realtime?: boolean;
}

/** A pipeline under test: a fresh instance per clip, and one teardown for the run. */
export interface LoadedPipeline {
  create: (emit: Emit) => ReplayPipeline;
  dispose: () => Promise<void>;
  /** Settles once a model loading off the frame thread is ready, so its load counts as cold load; rejects if it fails. */
  ready?: Promise<void>;
  /** Sidecar processes whose CPU and RSS the resource sampler reads. */
  childPids?: () => readonly number[];
  /** Clips the pipeline learns from (enrolment, calibration); `replay run` leaves them out, so none is scored. */
  reserves?: (clip: Clip) => boolean;
}

const noDispose = (): Promise<void> => Promise.resolve();

function energyParams(params: PipelineOptions["params"] = {}): EnergyEndpointerOptions {
  const { thresholdDbfs, silenceUs } = params;
  return { ...(typeof thresholdDbfs === "number" ? { thresholdDbfs } : {}), ...(typeof silenceUs === "number" ? { silenceUs } : {}) };
}

/** Enrolment and calibration clips come from the product's own manifest and the corpus root in the environment. */
const gateClipsFromCorpus: GateClips = {
  byId: async (ids) => {
    const clips = readManifest(defaultManifestPath()).clips;
    const read = clipSamples(corpusRoot({ env: process.env }));
    return Promise.all(ids.map((id) => {
      const clip = clips.find((c) => c.id === id);
      if (!clip) throw new Error(`no enrolment clip ${id} in the manifest`);
      return read(clip);
    }));
  },
  speech: async (select, preRollUs) => {
    const chosen = readManifest(defaultManifestPath()).clips.filter(select);
    if (chosen.length === 0) throw new Error("the speaker calibration selects no clip in the manifest");
    const read = clipSamples(corpusRoot({ env: process.env }));
    return Promise.all(chosen.map(async (clip) => speechSpan(await read(clip), clip.labels.turns ?? [], preRollUs)));
  },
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
  "always-listening": (options) => loadAlwaysListening(options.params, modelDir(process.env), gateClipsFromCorpus),
  kws: (options) => loadKws(options.params, modelDir(process.env)),
  "text-keyword": (options) => loadTextKeyword(options.params, modelDir(process.env)),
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
    const vad = benchSileroVad("v6.3");
    const model = startSmartTurnProcess({ modelPath: benchModelPath("smart-turn-v3.2-cpu"), threshold: params.threshold });
    const deps = { vad, detector: () => model.detector, waitForPredictions: options.realtime !== true };
    const childPids = () => (model.pid === undefined ? [] : [model.pid]);
    return { create: smartTurnPipeline(deps, params), dispose: model.terminate, ready: model.detector.then(() => undefined), childPids };
  },
  "sherpa-stt": (options) => loadSherpaStt(options.params ?? {}, sttContext(process.env)),
  "whisper-server": (options) => loadWhisper(options.params ?? {}, sttContext(process.env)),
  "apple-batch": (options) => loadAppleBatch(options.params ?? {}, sttContext(process.env)),
  moonshine: (options) => loadMoonshine(options.params ?? {}, sttContext(process.env)),
};

export const pipelineNames = (): string[] => Object.keys(PIPELINES);

interface TurnRoles {
  /** Closes turns, so a turn it never closed is a miss even in a run that emitted no `endpoint`. */
  endpointer: boolean;
  /** Decides complete or incomplete itself; only these have an end-of-turn classifier score. */
  classifier: boolean;
}

const ENDPOINTER = { endpointer: true, classifier: false };
const NEITHER = { endpointer: false, classifier: false };

type RolesOf = (params: Record<string, unknown> | undefined) => TurnRoles;

const TURN_ROLES: Record<string, RolesOf> = {
  "energy-endpointer": () => ENDPOINTER,
  "batch-whisper": () => ENDPOINTER,
  "always-listening": () => NEITHER,
  kws: () => NEITHER,
  "text-keyword": () => NEITHER,
  "silence-timer": () => ENDPOINTER,
  silero: () => ENDPOINTER,
  "smart-turn": () => ({ endpointer: true, classifier: true }),
  // Its own endpoint rule closes finals without an `endpoint` event; only the Silero segmenter emits them.
  "sherpa-stt": (params) => (params?.endpoint === "segmenter" ? ENDPOINTER : NEITHER),
  "whisper-server": () => ENDPOINTER,
  "apple-batch": () => ENDPOINTER,
  // Its own voice detector closes lines; it emits no `endpoint`.
  moonshine: () => NEITHER,
};

/** What a named pipeline, run with a params row, does with turn ends; `undefined` for a name this product does not run. */
export const turnRoles = (name: string, params?: Record<string, unknown>): TurnRoles | undefined => TURN_ROLES[name]?.(params);

export function loadPipeline(name: string, options: PipelineOptions = {}): LoadedPipeline {
  const make = PIPELINES[name];
  if (!make) throw new Error(`unknown pipeline ${name}; known: ${pipelineNames().join(", ")}`);
  return make(options);
}
