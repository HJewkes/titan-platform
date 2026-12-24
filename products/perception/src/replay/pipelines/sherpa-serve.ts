// The worker side of the sherpa-stt pipeline, imported by `sherpa-worker.ts` once it is running.
import { createRequire } from "node:module";
import type { MessagePort } from "node:worker_threads";
import { createRecognizer, isWorkerInit, LOADED, sherpaDecoder, type FromWorker, type ToWorker } from "./sherpa-stt.js";

/** Builds the recogniser, tells the waiting main thread it loaded, then decodes what the port sends. */
export function serveDecoder(port: MessagePort, init: unknown): void {
  if (!isWorkerInit(init)) throw new Error("sherpa-stt worker started without its init data");
  const recognizer = createRecognizer(createRequire(import.meta.url)("sherpa-onnx-node"), init.config);
  const flag = new Int32Array(init.loaded);
  Atomics.store(flag, 0, LOADED);
  Atomics.notify(flag, 0);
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
