// Worker entry for the moonshine pipeline: the WASM transcriber decodes here, so a decode pass never
// blocks the replay's frame pacing on the main thread. Started by `startMoonshine`, whose thread
// sleeps in Atomics.wait until this worker flags the load. Only builtins load statically, so any
// failure after that (the module, the WASM, a model file) still flags it instead of leaving the
// main thread asleep until its timeout: no 'error' event can reach a thread that is asleep.
import { parentPort, workerData } from "node:worker_threads";

/** Any state but the main thread's MOONSHINE_LOADED reads as a failed load. */
const FAILED = -1;

function loadFlag(data: unknown): Int32Array | undefined {
  const loaded: unknown = typeof data === "object" && data !== null ? Reflect.get(data, "loaded") : undefined;
  return loaded instanceof SharedArrayBuffer ? new Int32Array(loaded) : undefined;
}

async function main(): Promise<void> {
  const flag = loadFlag(workerData);
  if (!parentPort || !flag) return;
  try {
    const { serveMoonshine } = await import("./moonshine-serve.js");
    await serveMoonshine(parentPort, workerData);
  } catch (error) {
    if (Atomics.load(flag, 0) === 0) {
      Atomics.store(flag, 0, FAILED);
      Atomics.notify(flag, 0);
    }
    throw error;
  }
}

void main();
