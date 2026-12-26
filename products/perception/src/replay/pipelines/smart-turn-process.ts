import { fork } from "node:child_process";
import { existsSync } from "node:fs";
import type { TurnPrediction } from "@titan-design/turn-detect";

interface TimedDetector {
  predict(samples16k: Float32Array): Promise<TimedPrediction>;
}

interface SmartTurnInit {
  modelPath: string;
  threshold: number;
}

export interface ToDetector {
  seq: number;
  samples: Float32Array;
}
/** An answer with the model's own time in the child, so the hand-over can be told apart from inference. */
type TimedPrediction = TurnPrediction & { inferenceMs: number };
export type FromDetector = { loaded: true } | ({ seq: number } & TimedPrediction) | { seq: number; error: string };

export const isSmartTurnInit = (value: unknown): value is SmartTurnInit =>
  typeof value === "object" && value !== null && typeof Reflect.get(value, "modelPath") === "string" && typeof Reflect.get(value, "threshold") === "number";

export interface DetectorPort {
  postMessage(message: ToDetector): void;
  onMessage(listener: (message: FromDetector) => void): void;
  onError(listener: (error: Error) => void): void;
  onExit(listener: (code: number | null) => void): void;
}

type Waiter = { resolve: (prediction: TimedPrediction) => void; reject: (error: Error) => void };

/** Inference takes tens of ms, so only a wedged process is this late. */
const PREDICT_TIMEOUT_MS = 30_000;

/** Rejects `waiter` if it is not settled in time; settling it stops the clock. */
function timed(waiter: Waiter, onTimeout: () => void): Waiter {
  const timer = setTimeout(() => {
    onTimeout();
    waiter.reject(new Error(`smart-turn model process: no answer within ${PREDICT_TIMEOUT_MS} ms`));
  }, PREDICT_TIMEOUT_MS);
  const settle = <T>(finish: (value: T) => void) => (value: T) => (clearTimeout(timer), finish(value));
  return { resolve: settle(waiter.resolve), reject: settle(waiter.reject) };
}

/** The parent's side of the model process: answers matched by sequence number; a dead process fails every call, a silent one times out. */
export function processDetector(port: DetectorPort): TimedDetector {
  const waiting = new Map<number, Waiter>();
  let seq = 0;
  let dead: Error | undefined;
  const failAll = (error: Error) => {
    dead ??= error;
    for (const waiter of waiting.values()) waiter.reject(dead);
    waiting.clear();
  };
  port.onMessage((message) => {
    if (!("seq" in message)) return;
    const waiter = waiting.get(message.seq);
    waiting.delete(message.seq);
    if ("error" in message) waiter?.reject(new Error(`smart-turn model process: ${message.error}`));
    else waiter?.resolve({ probability: message.probability, complete: message.complete, inferenceMs: message.inferenceMs });
  });
  port.onError(failAll);
  port.onExit((code) => failAll(new Error(`smart-turn model process exited with code ${code}`)));
  return {
    predict: (samples) => {
      if (dead) return Promise.reject(dead);
      seq += 1;
      const id = seq;
      return new Promise((resolve, reject) => {
        waiting.set(id, timed({ resolve, reject }, () => waiting.delete(id)));
        port.postMessage({ seq: id, samples });
      });
    },
  };
}

interface DetectorChild {
  port: DetectorPort;
  terminate: () => Promise<void>;
  pid: number | undefined;
}

export interface DetectorStartDeps {
  spawn: (init: SmartTurnInit) => DetectorChild;
  loadTimeoutMs: number;
}

const CHILD_FILE = new URL("./smart-turn-child.js", import.meta.url);

/** A forked node process running a built entry file; the smoke test passes the built product's. */
export const childProcessDeps = (file: URL): DetectorStartDeps => ({
  spawn: (init) => {
    if (!existsSync(file)) throw new Error(`smart-turn: no model process entry at ${file.pathname}; build the product first`);
    // Advanced serialisation carries the Float32Array as itself; JSON would turn it into an object of indices.
    const child = fork(file, [JSON.stringify(init)], { serialization: "advanced", execArgv: [], stdio: ["ignore", "inherit", "inherit", "ipc"] });
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    return {
      port: { postMessage: (m) => void child.send(m), onMessage: (l) => child.on("message", l), onError: (l) => child.on("error", l), onExit: (l) => child.on("exit", l) },
      terminate: () => (child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : (child.kill(), exited)),
      pid: child.pid,
    };
  },
  loadTimeoutMs: 300_000,
});

interface SmartTurnProcess {
  /** Resolves once the model has loaded; on any failure before that the process is killed and this rejects. */
  detector: Promise<TimedDetector>;
  terminate: () => Promise<void>;
  pid: number | undefined;
}

function loaded(child: DetectorChild, client: TimedDetector, timeoutMs: number): Promise<TimedDetector> {
  return new Promise<TimedDetector>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`smart-turn: the model did not load within ${timeoutMs} ms`)), timeoutMs);
    timer.unref();
    const settle = (finish: () => void) => (clearTimeout(timer), finish());
    child.port.onMessage((message) => "loaded" in message && settle(() => resolve(client)));
    child.port.onError((error) => settle(() => reject(error)));
    child.port.onExit((code) => settle(() => reject(new Error(`smart-turn: the model process exited with code ${code} before it loaded`))));
  });
}

/**
 * Starts the Smart Turn model in its own process. Feature extraction and onnxruntime's session.run both hold the
 * thread they run on, and onnxruntime-node aborts once a second thread of a process uses it, which Silero on the
 * frame thread already does: so the model gets a process, not a worker thread.
 */
export function startSmartTurnProcess(init: SmartTurnInit, deps = childProcessDeps(CHILD_FILE)): SmartTurnProcess {
  const child = deps.spawn(init);
  const detector = loaded(child, processDetector(child.port), deps.loadTimeoutMs);
  detector.catch(() => void child.terminate());
  return { detector, terminate: child.terminate, pid: child.pid };
}
