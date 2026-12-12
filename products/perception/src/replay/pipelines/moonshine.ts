import { existsSync } from "node:fs";
import { basename } from "node:path";
import { Worker } from "node:worker_threads";
import type { Emit, ReplayPipeline } from "@titan-design/media-replay";
import { z } from "zod";
import { workerClient, type FromWorker, type ToWorker } from "./sherpa-stt.js";
import { pinnedModelPath, type SttContext } from "./stt-common.js";

/** moonshine-wasm's `ModelArch` values for the streaming English models. */
const ARCH = { "tiny-streaming": 2, "small-streaming": 4, "medium-streaming": 5 } as const;

const MoonshineParams = z.object({
  /** The model's directory under the model directory; every `bench/models.json` row whose file sits in it is loaded. */
  model: z.string().min(1),
  arch: z.enum(["tiny-streaming", "small-streaming", "medium-streaming"]),
  /** Audio between transcription passes; the library's default is 500 ms. */
  updateIntervalMs: z.number().int().positive().default(500),
});

type MoonshineParams = z.infer<typeof MoonshineParams>;

interface Line {
  text: string;
}

/** The slice of moonshine-wasm's `Stream` the decoder drives; tests pass a fake. */
export interface MoonshineStream {
  addListener(listener: { onLineTextChanged?: (event: { line: Line }) => void; onLineCompleted?: (event: { line: Line }) => void }): void;
  start(): void;
  addAudio(audio: Float32Array, sampleRate: number): void;
  transcribe(): unknown;
  stop(): void;
  close(): void;
}

/**
 * One clip's stream. Moonshine closes lines with its own voice detector: each change to a line's
 * text is a `partial`, and each completed line one `final`, in the order the lines complete.
 */
export function moonshineDecoder(stream: MoonshineStream, emit: Emit) {
  const send = (kind: "partial" | "final") => ({ line }: { line: Line }) => {
    const text = line.text.trim();
    if (text !== "") emit(kind, { text });
  };
  stream.addListener({ onLineTextChanged: send("partial"), onLineCompleted: send("final") });
  stream.start();
  return {
    audio(samples: Float32Array, sampleRate: number): void {
      stream.addAudio(samples, sampleRate);
      stream.transcribe();
    },
    /** Stopping forces a last pass, which completes any open line. */
    finish(): void {
      stream.stop();
      stream.close();
    },
  };
}

/** What the pipeline asks of a decoder, in this thread or a worker: one stream per clip. */
interface MoonshineClient {
  open(emit: Emit): void;
  audio(samples: Float32Array, sampleRate: number): void;
  finish(): Promise<void>;
}

/** A client that decodes on the calling thread, for the smoke test; a run uses the worker. */
export function inThreadClient(createStream: () => MoonshineStream): MoonshineClient {
  let decoder: ReturnType<typeof moonshineDecoder> | undefined;
  const current = () => {
    if (!decoder) throw new Error("moonshine client used before open");
    return decoder;
  };
  return {
    open: (emit) => void (decoder = moonshineDecoder(createStream(), emit)),
    audio: (samples, sampleRate) => current().audio(samples, sampleRate),
    finish: () => Promise.resolve(current().finish()),
  };
}

/** Feeds every frame to the stream; flush closes the clip's last line. */
export function moonshinePipeline(client: MoonshineClient) {
  return (emit: Emit): ReplayPipeline => {
    client.open(emit);
    return {
      push: (frame) => (frame.kind === "audio" ? client.audio(frame.samples, frame.sampleRate) : undefined),
      flush: () => client.finish(),
    };
  };
}

export interface MoonshineInit {
  /** Canonical file name (`encoder.ort`, ...) to its path. */
  files: [string, string][];
  arch: number;
  updateInterval: number;
  /** One Int32 the worker sets to MOONSHINE_LOADED once the model is loaded, or to any other non-zero value when it fails. */
  loaded: SharedArrayBuffer;
}

export const isMoonshineInit = (value: unknown): value is MoonshineInit =>
  typeof value === "object" && value !== null && Reflect.get(value, "loaded") instanceof SharedArrayBuffer && Array.isArray(Reflect.get(value, "files"));

export const MOONSHINE_LOADED = 1;
const LOAD_TIMEOUT_MS = 300_000;

/** Blocks until the worker has loaded the model, so the load counts as cold load, not as late frames. */
function waitLoaded(loaded: SharedArrayBuffer): void {
  const flag = new Int32Array(loaded);
  Atomics.wait(flag, 0, 0, LOAD_TIMEOUT_MS);
  const state = Atomics.load(flag, 0);
  if (state === MOONSHINE_LOADED) return;
  throw new Error(state === 0 ? `moonshine: the model did not load within ${LOAD_TIMEOUT_MS} ms` : "moonshine: the model failed to load in its worker");
}

interface WorkerHandle {
  port: { postMessage(message: ToWorker): void; onMessage(listener: (message: FromWorker) => void): void; onError(listener: (error: Error) => void): void };
  terminate: () => Promise<unknown>;
}

/** The thread boundary `startMoonshine` crosses; tests pass fakes. */
export interface MoonshineStartDeps {
  spawn: (init: MoonshineInit) => WorkerHandle;
  waitLoaded: (loaded: SharedArrayBuffer) => void;
}

const WORKER_FILE = new URL("./moonshine-worker.js", import.meta.url);

const realStartDeps: MoonshineStartDeps = {
  spawn: (init) => {
    if (!existsSync(WORKER_FILE)) throw new Error(`moonshine: no worker entry at ${WORKER_FILE.pathname}; build the product first`);
    const worker = new Worker(WORKER_FILE, { workerData: init });
    return {
      port: { postMessage: (m) => worker.postMessage(m), onMessage: (l) => worker.on("message", l), onError: (l) => worker.on("error", l) },
      terminate: () => worker.terminate(),
    };
  },
  waitLoaded,
};

/** Starts one decoder worker for the run and waits for its load; a failed load terminates it. */
export function startMoonshine(init: MoonshineInit, deps: MoonshineStartDeps = realStartDeps): { create: (emit: Emit) => ReplayPipeline; dispose: () => Promise<void> } {
  const worker = deps.spawn(init);
  const client = workerClient(worker.port);
  try {
    deps.waitLoaded(init.loaded);
  } catch (error) {
    void worker.terminate();
    throw error;
  }
  return { create: moonshinePipeline(client), dispose: async () => void (await worker.terminate()) };
}

/** Every pinned file in the model's directory, checked present before any worker starts. */
export function moonshineFiles(params: Pick<MoonshineParams, "model">, ctx: SttContext): [string, string][] {
  const ids = ctx.models.models.filter((m) => m.file?.startsWith(`${params.model}/`) === true).map((m) => m.id);
  if (ids.length === 0) throw new Error(`no bench/models.json files under ${params.model}/`);
  return ids.map((id) => {
    const path = pinnedModelPath(id, ctx.modelDir, ctx.models);
    return [basename(path), path];
  });
}

/** The `moonshine` pipeline from a `bench/pipelines.json` row. */
export function loadMoonshine(row: unknown, ctx: SttContext, deps?: MoonshineStartDeps): { create: (emit: Emit) => ReplayPipeline; dispose: () => Promise<void> } {
  const params = MoonshineParams.parse(row);
  const init = { files: moonshineFiles(params, ctx), arch: ARCH[params.arch], updateInterval: params.updateIntervalMs / 1000, loaded: new SharedArrayBuffer(4) };
  return startMoonshine(init, deps);
}
