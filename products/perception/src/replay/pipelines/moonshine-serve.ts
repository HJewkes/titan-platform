// The worker side of the moonshine pipeline, imported by `moonshine-worker.ts` once it is running.
import { readFile } from "node:fs/promises";
import type { MessagePort } from "node:worker_threads";
import { Transcriber } from "@moonshine-ai/moonshine-wasm";
import { isMoonshineInit, MOONSHINE_LOADED, moonshineDecoder } from "./moonshine.js";
import type { FromWorker, ToWorker } from "./sherpa-stt.js";

/** Loads the model from its files (no network: speaker ids stay off), flags the load, then decodes what the port sends. */
export async function serveMoonshine(port: MessagePort, init: unknown): Promise<void> {
  if (!isMoonshineInit(init)) throw new Error("moonshine worker started without its init data");
  const files = new Map(await Promise.all(init.files.map(async ([name, path]) => [name, new Uint8Array(await readFile(path))] as const)));
  const transcriber = await Transcriber.load({ files, modelArch: init.arch });
  const flag = new Int32Array(init.loaded);
  Atomics.store(flag, 0, MOONSHINE_LOADED);
  Atomics.notify(flag, 0);
  const send = (message: FromWorker) => port.postMessage(message);
  let decoder: ReturnType<typeof moonshineDecoder> | undefined;
  port.on("message", (message: ToWorker) => {
    if (message.type === "open") decoder = moonshineDecoder(transcriber.createStream({ updateInterval: init.updateInterval }), (kind, attrs) => send({ type: "emit", kind, ...(attrs ? { attrs } : {}) }));
    else if (message.type === "audio") decoder?.audio(message.samples, message.sampleRate);
    else {
      decoder?.finish();
      decoder = undefined;
      send({ type: "finished", seq: message.seq });
    }
  });
}
