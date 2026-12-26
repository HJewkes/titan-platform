import type { Emit, PacedFrame, ReplayEventKind } from "@titan-design/media-replay";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { bpeVocab, inThreadClient, recognizerConfig, SherpaSttParams, sherpaStt, startSherpaStt, waitLoaded, workerClient, type FromWorker, type OnlineRecognizer, type SherpaStartDeps, type ToWorker, type WorkerPort } from "./sherpa-stt.js";
import type { SileroSegments } from "./stt-common.js";

const FRAME = 320;

/**
 * One decode step per 20 ms of audio; `script[n - 1]` is the text after n steps since the last
 * reset, and a stream that has heard only silence (the tail padding) has no text.
 */
function fakeRecognizer(script: readonly string[], endpointAfterStep?: number): OnlineRecognizer {
  let buffered = 0;
  let step = 0;
  let heard = false;
  const accept = ({ samples }: { samples: Float32Array }) => {
    buffered += samples.length;
    heard ||= samples.some((s) => s !== 0);
  };
  const stream = { acceptWaveform: accept, inputFinished: () => undefined };
  const restart = () => ((step = 0), (heard = false));
  return {
    createStream: () => ((buffered = 0), restart(), stream),
    isReady: () => buffered >= FRAME,
    decode: () => ((buffered -= FRAME), (step += 1)),
    isEndpoint: () => step === endpointAfterStep,
    reset: () => void restart(),
    getResult: () => ({ text: heard ? (script[Math.min(step, script.length) - 1] ?? "") : "" }),
  };
}

function frame(index: number): PacedFrame {
  return { kind: "audio", t_us: index * 20_000, samples: new Float32Array(FRAME).fill(0.1), sampleRate: 16_000, tail: false, index, scheduled_ns: 0n, host_ns: 0n, lateness_ns: 0n };
}

function recorder(): { emit: Emit; events: { kind: ReplayEventKind; text?: unknown }[] } {
  const events: { kind: ReplayEventKind; text?: unknown }[] = [];
  return { events, emit: (kind, attrs) => events.push({ kind, ...(attrs && "text" in attrs ? { text: attrs.text } : {}) }) };
}

async function replay(pipeline: ReturnType<ReturnType<typeof sherpaStt>>, frames: number): Promise<void> {
  for (let i = 0; i < frames; i += 1) await pipeline.push(frame(i));
  await pipeline.flush();
}

const options = { useEndpoint: true, tailPaddingSamples: FRAME * 2, sampleRate: 16_000 };

describe("sherpa-stt pipeline", () => {
  it("emits a repeated identical partial once and puts the whole text in the final", async () => {
    const { emit, events } = recorder();
    const recognizer = fakeRecognizer(["", "turn the", "turn the", "turn the", "turn the lamp on"]);

    await replay(sherpaStt(inThreadClient(recognizer, options))(emit), 5);

    expect(events).toEqual([
      { kind: "partial", text: "turn the" },
      { kind: "partial", text: "turn the lamp on" },
      { kind: "final", text: "turn the lamp on" },
    ]);
  });

  it("closes a final when sherpa's endpoint fires and starts the next utterance empty", async () => {
    const { emit, events } = recorder();
    const recognizer = fakeRecognizer(["one", "one two", "three"], 2);

    await replay(sherpaStt(inThreadClient(recognizer, options))(emit), 3);

    expect(events.filter((e) => e.kind === "final")).toEqual([{ kind: "final", text: "one two" }, { kind: "final", text: "three" }]);
  });

  it("with the shared segmenter, ignores sherpa's endpoint and finals on each segment close", async () => {
    const { emit, events } = recorder();
    const recognizer = fakeRecognizer(["one", "one two", "one two three"], 1);
    let pushes = 0;
    const gate: SileroSegments = { push: () => Promise.resolve((pushes += 1) === 3 ? [new Int16Array(1)] : []), flush: () => [] };

    await replay(sherpaStt(inThreadClient(recognizer, { ...options, useEndpoint: false }), () => gate)(emit), 3);

    expect(events.filter((e) => e.kind !== "partial").map((e) => e.kind)).toEqual(["endpoint", "final"]);
    expect(events.find((e) => e.kind === "final")?.text).toBe("one two three");
  });
});

describe("sherpa-stt worker client", () => {
  it("forwards the worker's emits and resolves a finish only on its own ack", async () => {
    const posted: ToWorker[] = [];
    let onMessage: (message: FromWorker) => void = () => undefined;
    const port = { postMessage: (m: ToWorker) => void posted.push(m), onMessage: (listener: (m: FromWorker) => void) => void (onMessage = listener), onError: () => undefined, onExit: () => undefined };
    const { emit, events } = recorder();
    const client = workerClient(port);
    client.open(emit);
    let finished = false;
    const finishing = client.finish().then(() => (finished = true));

    onMessage({ type: "emit", kind: "final", attrs: { text: "hello" } });
    await Promise.resolve();
    const beforeAck = finished;
    const finish = posted.find((m) => m.type === "finish");
    onMessage({ type: "finished", seq: finish?.type === "finish" ? finish.seq : -1 });
    await finishing;

    expect(beforeAck).toBe(false);
    expect(events).toEqual([{ kind: "final", text: "hello" }]);
  });

  /** A worker that never answers; the test plays its death. */
  function dyingWorker() {
    let onError: (error: Error) => void = () => undefined;
    let onExit: (code: number) => void = () => undefined;
    const port: WorkerPort = {
      postMessage: () => undefined,
      onMessage: () => undefined,
      onError: (listener) => void (onError = listener),
      onExit: (listener) => void (onExit = listener),
    };
    return { port, error: (error: Error) => onError(error), exit: (code: number) => onExit(code) };
  }

  it("rejects a flush that is waiting when the worker exits, and every later one", async () => {
    const worker = dyingWorker();
    const pipeline = sherpaStt(workerClient(worker.port))(recorder().emit);
    const waiting = pipeline.flush();

    worker.exit(3);

    await expect(waiting).rejects.toThrow("decoder worker exited with code 3");
    await expect(pipeline.flush()).rejects.toThrow("decoder worker exited with code 3");
  });

  it("fails later flushes with the worker's own error, not the exit that follows it", async () => {
    const worker = dyingWorker();
    const pipeline = sherpaStt(workerClient(worker.port))(recorder().emit);

    worker.error(new Error("decode failed"));
    worker.exit(1);

    await expect(pipeline.flush()).rejects.toThrow("decode failed");
  });

  // Without the catch on a mid-clip finish, vitest fails the run on the unhandled rejection.
  it("holds a mid-clip finish's failure for the flush, leaving no unhandled rejection", async () => {
    const worker = dyingWorker();
    const gate: SileroSegments = { push: () => Promise.resolve([new Int16Array(1)]), flush: () => [] };
    const pipeline = sherpaStt(workerClient(worker.port), () => gate)(recorder().emit);
    await pipeline.push(frame(0));

    worker.exit(1);
    await new Promise((resolve) => setImmediate(resolve));

    await expect(pipeline.flush()).rejects.toThrow(/exited with code 1/);
  });
});

describe("sherpa-stt config", () => {
  it("sets hotwords and the BPE vocabulary only when the row asks for them", () => {
    const plain = recognizerConfig("/m", SherpaSttParams.parse({ model: "x" }));
    const hot = recognizerConfig("/m", SherpaSttParams.parse({ model: "x", hotwords: true, decodingMethod: "modified_beam_search" }), { hotwordsFile: "/t/h.txt", bpeVocab: "/t/bpe.vocab" });

    expect(plain).not.toHaveProperty("hotwordsFile");
    expect(hot).toMatchObject({ hotwordsFile: "/t/h.txt", decodingMethod: "modified_beam_search", modelConfig: { modelingUnit: "bpe", bpeVocab: "/t/bpe.vocab" } });
  });

  it("refuses hotwords under greedy search, where sherpa ignores them", () => {
    expect(() => SherpaSttParams.parse({ model: "x", hotwords: true })).toThrow(/modified_beam_search/);
  });

  it("derives a BPE vocabulary with every token at one score", () => {
    expect(bpeVocab("<unk> 0\n▁the 1\ning 2\n")).toBe("<unk>\t-1.0\n▁the\t-1.0\ning\t-1.0\n");
  });
});

describe("sherpa-stt worker start", () => {
  function fakeWorker(order: string[]) {
    const handle = {
      terminated: 0,
      port: { postMessage: () => undefined, onMessage: () => undefined, onError: () => void order.push("error listener"), onExit: () => undefined },
      terminate: () => ((handle.terminated += 1), Promise.resolve()),
    };
    return handle;
  }

  it("terminates the worker and removes the hotwords scratch when the load fails, with the error listener on before the wait", () => {
    const dir = mkdtempSync(join(tmpdir(), "sherpa-start-"));
    writeFileSync(join(dir, "tokens.txt"), "<unk> 0\n▁the 1\n");
    const order: string[] = [];
    const worker = fakeWorker(order);
    let hotwordsFile = "";
    const deps: SherpaStartDeps = {
      spawn: (init) => ((hotwordsFile = String(init.config.hotwordsFile)), worker),
      waitLoaded: () => {
        order.push("wait");
        throw new Error("the recogniser failed to load");
      },
    };
    const params = SherpaSttParams.parse({ model: "x", hotwords: true, decodingMethod: "modified_beam_search" });

    try {
      expect(() => startSherpaStt(params, { dir, aliases: ["pnpm"] }, deps)).toThrow(/failed to load/);
      expect(worker.terminated).toBe(1);
      expect(order).toEqual(["error listener", "wait"]);
      expect(existsSync(dirname(hotwordsFile))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a segmenter row without the segmenter before spawning any worker", () => {
    let spawned = 0;
    const deps: SherpaStartDeps = { spawn: () => ((spawned += 1), fakeWorker([])), waitLoaded: () => undefined };

    expect(() => startSherpaStt(SherpaSttParams.parse({ model: "x", endpoint: "segmenter" }), { dir: "/m", aliases: [] }, deps)).toThrow(/segmenter/);
    expect(spawned).toBe(0);
  });

  it("reads a load flag the worker set to failure as a failed load, without waiting out the timeout", () => {
    const loaded = new SharedArrayBuffer(4);
    new Int32Array(loaded)[0] = -1;

    expect(() => waitLoaded(loaded)).toThrow(/failed to load/);
  });
});
