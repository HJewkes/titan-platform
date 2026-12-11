// Worker entry for the sherpa-stt pipeline: the streaming recogniser decodes here, so a decode never
// blocks the replay's frame pacing on the main thread. Started by `startSherpaStt`.
import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";
import { sherpaDecoder, type FromWorker, type OnlineRecognizer, type ToWorker, type WorkerInit } from "./sherpa-stt.js";

type RecognizerClass = new (config: Record<string, unknown>) => OnlineRecognizer;

function recognizerClass(addon: unknown): RecognizerClass {
  const found: unknown = typeof addon === "object" && addon !== null ? Reflect.get(addon, "OnlineRecognizer") : undefined;
  if (typeof found !== "function") throw new Error("sherpa-onnx-node has no OnlineRecognizer");
  return found as RecognizerClass;
}

function serve(port: NonNullable<typeof parentPort>, init: WorkerInit): void {
  const Recognizer = recognizerClass(createRequire(import.meta.url)("sherpa-onnx-node"));
  const recognizer = new Recognizer(init.config);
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
  send({ type: "ready" });
}

if (parentPort) serve(parentPort, workerData as WorkerInit);
