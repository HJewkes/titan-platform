import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { Emit, PacedFrame, ReplayEventKind, ReplayPipeline } from "@titan-design/media-replay";
import { z } from "zod";
import { pinnedModelPath, SAMPLE_RATE, sileroFactory, termAliases, type SileroSegments, type SttContext } from "./stt-common.js";

/** The slice of sherpa-onnx-node's `OnlineStream` the decoder drives. */
interface OnlineStream {
  acceptWaveform(wave: { samples: Float32Array; sampleRate: number }): void;
  inputFinished(): void;
}

/** The slice of sherpa-onnx-node's `OnlineRecognizer` the decoder drives; tests pass a fake. */
export interface OnlineRecognizer {
  createStream(): OnlineStream;
  isReady(stream: OnlineStream): boolean;
  decode(stream: OnlineStream): void;
  isEndpoint(stream: OnlineStream): boolean;
  reset(stream: OnlineStream): void;
  getResult(stream: OnlineStream): { text: string };
}

const isRecognizer = (value: unknown): value is OnlineRecognizer =>
  typeof value === "object" && value !== null && ["createStream", "isReady", "decode", "isEndpoint", "reset", "getResult"].every((name) => typeof Reflect.get(value, name) === "function");

/** Builds the addon's `OnlineRecognizer` (CommonJS, loaded with `require`) and checks it has the methods the decoder drives. */
export function createRecognizer(addon: unknown, config: Record<string, unknown>): OnlineRecognizer {
  const Recognizer: unknown = typeof addon === "object" && addon !== null ? Reflect.get(addon, "OnlineRecognizer") : undefined;
  if (typeof Recognizer !== "function") throw new Error("sherpa-onnx-node has no OnlineRecognizer");
  const recognizer: unknown = Reflect.construct(Recognizer, [config]);
  if (!isRecognizer(recognizer)) throw new Error("sherpa-onnx-node's OnlineRecognizer lacks the streaming methods");
  return recognizer;
}

export const SherpaSttParams = z.object({
  /** A `bench/models.json` id whose archive holds a streaming transducer. */
  model: z.string().min(1),
  decodingMethod: z.enum(["greedy_search", "modified_beam_search"]).default("greedy_search"),
  /** Bias towards the terms.json aliases; sherpa applies hotwords only under modified beam search. */
  hotwords: z.boolean().default(false),
  hotwordsScore: z.number().positive().default(1.5),
  numThreads: z.number().int().positive().default(4),
  /** `sherpa`: the recogniser's endpoint rule closes each final. `segmenter`: the shared Silero row does. */
  endpoint: z.enum(["sherpa", "segmenter"]).default("sherpa"),
  rule1MinTrailingSilence: z.number().positive().optional(),
  rule2MinTrailingSilence: z.number().positive().optional(),
  rule3MinUtteranceLength: z.number().positive().optional(),
  /** Silence fed before `inputFinished` so the last chunk decodes; one chunk or more. */
  tailPaddingMs: z.number().int().nonnegative().default(600),
  segmenter: z.record(z.string(), z.number()).optional(),
}).refine((p) => !p.hotwords || p.decodingMethod === "modified_beam_search", "hotwords need decodingMethod modified_beam_search");

export type SherpaSttParams = z.infer<typeof SherpaSttParams>;

/** What the pipeline asks of a decoder, in this thread or a worker: one stream per clip. */
interface SherpaClient {
  open(emit: Emit): void;
  audio(samples: Float32Array, sampleRate: number): void;
  /** Closes the utterance now: pads, decodes what is left, emits its `final`, starts a new stream. */
  finish(): Promise<void>;
}

/**
 * The decode loop for one clip. A `partial` goes out only when the text changes; a `final` carries
 * the utterance's whole text when sherpa's endpoint fires (if `useEndpoint`) or on `finish`.
 */
export function sherpaDecoder(recognizer: OnlineRecognizer, emit: Emit, options: { useEndpoint: boolean; tailPaddingSamples: number; sampleRate: number }) {
  let stream = recognizer.createStream();
  let shown = "";
  const drain = () => {
    while (recognizer.isReady(stream)) recognizer.decode(stream);
    const text = recognizer.getResult(stream).text.trim();
    if (text !== "" && text !== shown) emit("partial", { text: (shown = text) });
  };
  const final = () => {
    if (shown !== "") emit("final", { text: shown });
    shown = "";
  };
  return {
    audio(samples: Float32Array, sampleRate: number): void {
      stream.acceptWaveform({ samples, sampleRate });
      drain();
      if (!options.useEndpoint || !recognizer.isEndpoint(stream)) return;
      final();
      recognizer.reset(stream);
    },
    finish(): void {
      stream.acceptWaveform({ samples: new Float32Array(options.tailPaddingSamples), sampleRate: options.sampleRate });
      stream.inputFinished();
      drain();
      final();
      stream = recognizer.createStream();
    },
  };
}

/** A client that decodes on the calling thread: unit tests, and a fallback where workers cannot load the addon. */
export function inThreadClient(recognizer: OnlineRecognizer, options: { useEndpoint: boolean; tailPaddingSamples: number; sampleRate: number }): SherpaClient {
  let decoder: ReturnType<typeof sherpaDecoder> | undefined;
  const current = () => {
    if (!decoder) throw new Error("sherpa client used before open");
    return decoder;
  };
  return {
    open: (emit) => void (decoder = sherpaDecoder(recognizer, emit, options)),
    audio: (samples, sampleRate) => current().audio(samples, sampleRate),
    finish: () => Promise.resolve(current().finish()),
  };
}

type AudioFrame = Extract<PacedFrame, { kind: "audio" }>;

/**
 * Feeds every 20 ms frame to the streaming recogniser. With a segmenter, each Silero segment close
 * emits `endpoint` and finishes the utterance, so finals line up with the batch engines' rows.
 */
export function sherpaStt(client: SherpaClient, segments?: () => SileroSegments) {
  return (emit: Emit): ReplayPipeline => {
    client.open(emit);
    const gate = segments?.();
    // A finish is not awaited on the push path: a worker decodes it while later frames keep pace.
    const finishing: Promise<void>[] = [];
    const finish = () => {
      const finished = client.finish();
      // Flush reports a failure; until then a dead worker's rejection must not count as unhandled.
      finished.catch(() => undefined);
      finishing.push(finished);
    };
    const push = async (frame: AudioFrame) => {
      client.audio(frame.samples, frame.sampleRate);
      if (!gate || (await gate.push(frame.samples)).length === 0) return;
      emit("endpoint");
      finish();
    };
    const flush = async () => {
      if (gate && gate.flush().length > 0) emit("endpoint");
      finish();
      await Promise.all(finishing);
    };
    return { push: (frame) => (frame.kind === "audio" ? push(frame) : undefined), flush };
  };
}

interface HotwordFiles {
  hotwordsFile: string;
  bpeVocab: string;
}

/**
 * The recogniser config for a Nemotron-style streaming transducer archive (encoder, decoder and
 * joiner int8 graphs, 128 mel bins). Hotwords are plain words, so sherpa needs a BPE vocabulary
 * to tokenise them; the archive ships none, so one is derived from its tokens (see `bpeVocab`).
 */
export function recognizerConfig(dir: string, params: SherpaSttParams, hotwords?: HotwordFiles): Record<string, unknown> {
  const rules = { rule1MinTrailingSilence: params.rule1MinTrailingSilence, rule2MinTrailingSilence: params.rule2MinTrailingSilence, rule3MinUtteranceLength: params.rule3MinUtteranceLength };
  return {
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 128 },
    modelConfig: {
      transducer: { encoder: join(dir, "encoder.int8.onnx"), decoder: join(dir, "decoder.int8.onnx"), joiner: join(dir, "joiner.int8.onnx") },
      tokens: join(dir, "tokens.txt"),
      numThreads: params.numThreads,
      provider: "cpu",
      debug: 0,
      ...(hotwords ? { modelingUnit: "bpe", bpeVocab: hotwords.bpeVocab } : {}),
    },
    decodingMethod: params.decodingMethod,
    enableEndpoint: params.endpoint === "sherpa" ? 1 : 0,
    ...Object.fromEntries(Object.entries(rules).filter(([, v]) => v !== undefined)),
    ...(hotwords ? { hotwordsFile: hotwords.hotwordsFile, hotwordsScore: params.hotwordsScore } : {}),
  };
}

/** Every token at an equal score, so sherpa's hotword encoder takes the longest match, as upstream's examples do. */
export const bpeVocab = (tokensTxt: string): string =>
  tokensTxt.split("\n").map((line) => line.trim().split(" ")[0]).filter((token) => token !== undefined && token !== "").map((token) => `${token}\t-1.0`).join("\n") + "\n";

function writeHotwords(dir: string, aliases: readonly string[]): { files: HotwordFiles; scratch: string } {
  const scratch = mkdtempSync(join(tmpdir(), "sherpa-stt-"));
  const files = { hotwordsFile: join(scratch, "hotwords.txt"), bpeVocab: join(scratch, "bpe.vocab") };
  writeFileSync(files.hotwordsFile, `${aliases.join("\n")}\n`);
  writeFileSync(files.bpeVocab, bpeVocab(readFileSync(join(dir, "tokens.txt"), "utf8")));
  return { files, scratch };
}

export type ToWorker = { type: "open" } | { type: "audio"; samples: Float32Array; sampleRate: number } | { type: "finish"; seq: number };
export type FromWorker = { type: "emit"; kind: ReplayEventKind; attrs?: Record<string, unknown> } | { type: "finished"; seq: number };

interface WorkerInit {
  config: Record<string, unknown>;
  decoder: Parameters<typeof sherpaDecoder>[2];
  /** One Int32 the worker sets to LOADED once the recogniser is built, or to any other non-zero value when it fails. */
  loaded: SharedArrayBuffer;
}

export const isWorkerInit = (value: unknown): value is WorkerInit =>
  typeof value === "object" && value !== null && Reflect.get(value, "loaded") instanceof SharedArrayBuffer && typeof Reflect.get(value, "config") === "object";

export const LOADED = 1;
const LOAD_TIMEOUT_MS = 300_000;

/**
 * Blocks until the worker has built the recogniser, so the model loads inside the run's cold-load
 * timing rather than as late frames on the first clip.
 */
export function waitLoaded(loaded: SharedArrayBuffer): void {
  const flag = new Int32Array(loaded);
  Atomics.wait(flag, 0, 0, LOAD_TIMEOUT_MS);
  const state = Atomics.load(flag, 0);
  if (state === LOADED) return;
  if (state !== 0) throw new Error("sherpa-stt: the recogniser failed to load in its worker");
  throw new Error(`sherpa-stt: the recogniser did not load within ${LOAD_TIMEOUT_MS} ms`);
}

export interface WorkerPort {
  postMessage(message: ToWorker): void;
  onMessage(listener: (message: FromWorker) => void): void;
  onError(listener: (error: Error) => void): void;
  onExit(listener: (code: number) => void): void;
}

export const portOf = (worker: Worker): WorkerPort => ({
  postMessage: (message) => worker.postMessage(message),
  onMessage: (listener) => worker.on("message", listener),
  onError: (listener) => worker.on("error", listener),
  onExit: (listener) => worker.on("exit", listener),
});

/** Finish requests awaiting the worker's ack, by sequence number; once the worker is dead every request fails. */
function finishAcks() {
  let seq = 0;
  let dead: Error | undefined;
  const waiting = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();
  return {
    request(post: (seq: number) => void): Promise<void> {
      if (dead) return Promise.reject(dead);
      seq += 1;
      const id = seq;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        post(id);
      });
    },
    settle(id: number): void {
      waiting.get(id)?.resolve();
      waiting.delete(id);
    },
    failAll(error: Error): void {
      dead ??= error;
      for (const pending of waiting.values()) pending.reject(dead);
      waiting.clear();
    },
  };
}

/** The main-thread side of a decoder worker. Messages on one port arrive in order, so each finish ack follows its emits. */
export function workerClient(worker: WorkerPort): SherpaClient {
  let emit: Emit | undefined;
  const acks = finishAcks();
  worker.onMessage((message) => {
    if (message.type === "emit") emit?.(message.kind, message.attrs);
    else acks.settle(message.seq);
  });
  worker.onError((error) => acks.failAll(error));
  worker.onExit((code) => acks.failAll(new Error(`decoder worker exited with code ${code}`)));
  return {
    open: (next) => {
      emit = next;
      worker.postMessage({ type: "open" });
    },
    // A frame can view a whole clip's buffer, and cloning a view copies its buffer: send a copy.
    audio: (samples, sampleRate) => worker.postMessage({ type: "audio", samples: samples.slice(), sampleRate }),
    finish: () => acks.request((seq) => worker.postMessage({ type: "finish", seq })),
  };
}

interface SherpaSttContext {
  /** The extracted model archive. */
  dir: string;
  aliases: readonly string[];
  segments?: () => SileroSegments;
}

/** A started decoder worker as the loader drives it: its port and its teardown. */
interface SherpaWorkerHandle {
  port: WorkerPort;
  terminate: () => Promise<unknown>;
}

/** The thread boundary `startSherpaStt` crosses; tests pass fakes. */
export interface SherpaStartDeps {
  spawn: (init: WorkerInit) => SherpaWorkerHandle;
  waitLoaded: (loaded: SharedArrayBuffer) => void;
}

const WORKER_FILE = new URL("./sherpa-worker.js", import.meta.url);

const realStartDeps: SherpaStartDeps = {
  spawn: (init) => {
    // A missing entry file would only surface as an 'error' event, which a thread asleep in waitLoaded never sees.
    if (!existsSync(WORKER_FILE)) throw new Error(`sherpa-stt: no worker entry at ${WORKER_FILE.pathname}; build the product first`);
    const worker = new Worker(WORKER_FILE, { workerData: init });
    return { port: portOf(worker), terminate: () => worker.terminate() };
  },
  waitLoaded,
};

/** Spawns the worker and waits for its load; the client's error listener is on before the wait, and any failure terminates the worker. */
function spawnLoaded(init: WorkerInit, deps: SherpaStartDeps): { client: SherpaClient; worker: SherpaWorkerHandle } {
  const worker = deps.spawn(init);
  const client = workerClient(worker.port);
  try {
    deps.waitLoaded(init.loaded);
  } catch (error) {
    void worker.terminate();
    throw error;
  }
  return { client, worker };
}

/** Starts one decoder worker for the run; the hotwords scratch directory goes with it, at dispose or on a failed start. */
export function startSherpaStt(params: SherpaSttParams, ctx: SherpaSttContext, deps: SherpaStartDeps = realStartDeps): { create: (emit: Emit) => ReplayPipeline; dispose: () => Promise<void> } {
  const segments = params.endpoint === "segmenter" ? ctx.segments : undefined;
  if (params.endpoint === "segmenter" && !segments) throw new Error("sherpa-stt with endpoint segmenter needs the Silero segmenter");
  const hot = params.hotwords ? writeHotwords(ctx.dir, ctx.aliases) : undefined;
  const decoder = { useEndpoint: params.endpoint === "sherpa", tailPaddingSamples: (params.tailPaddingMs * SAMPLE_RATE) / 1000, sampleRate: SAMPLE_RATE };
  let started: ReturnType<typeof spawnLoaded>;
  try {
    started = spawnLoaded({ config: recognizerConfig(ctx.dir, params, hot?.files), decoder, loaded: new SharedArrayBuffer(4) }, deps);
  } catch (error) {
    if (hot) rmSync(hot.scratch, { recursive: true, force: true });
    throw error;
  }
  return {
    create: sherpaStt(started.client, segments),
    dispose: async () => {
      await started.worker.terminate();
      if (hot) await rm(hot.scratch, { recursive: true, force: true });
    },
  };
}

/** The `sherpa-stt` pipeline from a `bench/pipelines.json` row. */
export function loadSherpaStt(row: unknown, ctx: SttContext): { create: (emit: Emit) => ReplayPipeline; dispose: () => Promise<void> } {
  const params = SherpaSttParams.parse(row);
  return startSherpaStt(params, {
    dir: pinnedModelPath(params.model, ctx.modelDir, ctx.models),
    aliases: termAliases(ctx.terms),
    ...(params.endpoint === "segmenter" ? { segments: sileroFactory(ctx, params.segmenter) } : {}),
  });
}
