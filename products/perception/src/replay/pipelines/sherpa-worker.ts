// Worker entry for the sherpa-stt pipeline: the streaming recogniser decodes here, so a decode never
// blocks the replay's frame pacing on the main thread. Started by `startSherpaStt`, whose thread
// sleeps in Atomics.wait until this worker flags the load. Only builtins load statically, so any
// failure after that (a module import, the addon, the model) still flags it instead of leaving the
// main thread asleep until its timeout: no 'error' event can reach a thread that is asleep.
import { parentPort, workerData } from "node:worker_threads";

/** Any state but the main thread's LOADED reads as a failed load. */
const FAILED = -1;

function loadFlag(data: unknown): Int32Array | undefined {
  const loaded: unknown = typeof data === "object" && data !== null ? Reflect.get(data, "loaded") : undefined;
  return loaded instanceof SharedArrayBuffer ? new Int32Array(loaded) : undefined;
}

async function main(): Promise<void> {
  const flag = loadFlag(workerData);
  if (!parentPort || !flag) return;
  try {
    const { serveDecoder } = await import("./sherpa-serve.js");
    serveDecoder(parentPort, workerData);
  } catch (error) {
    if (Atomics.load(flag, 0) === 0) {
      Atomics.store(flag, 0, FAILED);
      Atomics.notify(flag, 0);
    }
    throw error;
  }
}

void main();
