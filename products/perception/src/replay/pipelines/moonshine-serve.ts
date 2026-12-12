// The worker side of the moonshine pipeline, imported by `moonshine-worker.ts` once it is running.
import { readFile } from "node:fs/promises";
import type { MessagePort } from "node:worker_threads";
import { Transcriber } from "@moonshine-ai/moonshine-wasm";
import type { Emit } from "@titan-design/media-replay";
import { isMoonshineInit, MOONSHINE_LOADED, moonshineDecoder, type MoonshineInit } from "./moonshine.js";
import type { FromWorker, ToWorker } from "./sherpa-stt.js";

/** The transcriber from the model's files, in memory; speaker ids stay off, so nothing is fetched. */
export async function loadTranscriber(init: Pick<MoonshineInit, "files" | "arch">): Promise<Transcriber> {
  const files = new Map(await Promise.all(init.files.map(async ([name, path]) => [name, new Uint8Array(await readFile(path))] as const)));
  return Transcriber.load({ files, modelArch: init.arch });
}

/** Loads the model, flags the load, then decodes what the port sends. */
export async function serveMoonshine(port: MessagePort, init: unknown): Promise<void> {
  if (!isMoonshineInit(init)) throw new Error("moonshine worker started without its init data");
  const transcriber = await loadTranscriber(init);
  const flag = new Int32Array(init.loaded);
  Atomics.store(flag, 0, MOONSHINE_LOADED);
  Atomics.notify(flag, 0);
  const send = (message: FromWorker) => port.postMessage(message);
  let decoder: ReturnType<typeof moonshineDecoder> | undefined;
  const emit: Emit = (kind, attrs) => send({ type: "emit", kind, ...(attrs ? { attrs } : {}) });
  port.on("message", (message: ToWorker) => {
    if (message.type === "open") decoder = moonshineDecoder(transcriber.createStream({ updateInterval: init.updateInterval }), emit);
    else if (message.type === "audio") decoder?.audio(message.samples, message.sampleRate);
    else {
      decoder?.finish();
      decoder = undefined;
      send({ type: "finished", seq: message.seq });
    }
  });
}
