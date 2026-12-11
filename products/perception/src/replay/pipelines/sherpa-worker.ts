// Worker entry for the sherpa-stt pipeline: the streaming recogniser decodes here, so a decode never
// blocks the replay's frame pacing on the main thread. Started by `startSherpaStt`.
import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";
import { createRecognizer, isWorkerInit, LOAD_FAILED, LOADED, sherpaDecoder, type FromWorker, type OnlineRecognizer, type ToWorker, type WorkerInit } from "./sherpa-stt.js";

function load(init: WorkerInit): OnlineRecognizer {
  const flag = new Int32Array(init.loaded);
  try {
    const recognizer = createRecognizer(createRequire(import.meta.url)("sherpa-onnx-node"), init.config);
    Atomics.store(flag, 0, LOADED);
    return recognizer;
  } catch (error) {
    Atomics.store(flag, 0, LOAD_FAILED);
    throw error;
  } finally {
    Atomics.notify(flag, 0);
  }
}

function serve(port: NonNullable<typeof parentPort>, init: WorkerInit): void {
  const recognizer = load(init);
  const send = (message: FromWorker) => port.postMessage(message);
  let decoder: ReturnType<typeof sherpaDecoder> | undefined;
  port.on("message", (message: ToWorker) => {
    if (message.type === "open") decoder = sherpaDecoder(recognizer, (kind, attrs) => send({ type: "emit", kind, ...(attrs ? { attrs } : {}) }), init.decoder);
    else if (message.type === "audio") decoder?.audio(message.samples, message.sampleRate);
    else {
      decoder?.finish();
      send({ type: "finished", seq: message.seq });
    }
  });
}

if (parentPort && isWorkerInit(workerData)) serve(parentPort, workerData);
