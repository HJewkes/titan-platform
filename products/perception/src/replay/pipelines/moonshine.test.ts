import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReplayEventKind } from "@titan-design/media-replay";
import { afterEach, describe, expect, it } from "vitest";
import type { ModelsRule } from "../../bench/rules.js";
import { loadMoonshine, moonshineDecoder, startMoonshine, type MoonshineInit, type MoonshineStartDeps, type MoonshineStream } from "./moonshine.js";
import type { FromWorker } from "./sherpa-stt.js";

type Listener = Parameters<MoonshineStream["addListener"]>[0];

/** A stream that replays scripted line events, one step per transcribe pass, and completes the open line on stop. */
function scriptedStream(steps: readonly { text: string; complete?: boolean }[]): MoonshineStream & { closed: boolean } {
  let listener: Listener = {};
  let step = 0;
  let open: string | undefined;
  const stream = {
    closed: false,
    addListener: (next: Listener) => void (listener = next),
    start: () => undefined,
    addAudio: () => undefined,
    transcribe: () => {
      const next = steps[step++];
      if (!next) return;
      listener.onLineTextChanged?.({ line: { text: next.text } });
      if (next.complete) listener.onLineCompleted?.({ line: { text: next.text } });
      open = next.complete ? undefined : next.text;
    },
    stop: () => {
      if (open !== undefined) listener.onLineCompleted?.({ line: { text: open } });
    },
    close: () => void (stream.closed = true),
  };
  return stream;
}

describe("moonshineDecoder", () => {
  it("emits each line text change as a partial and each completed line as one final, in completion order", () => {
    const events: [ReplayEventKind, unknown][] = [];
    const stream = scriptedStream([{ text: "turn the" }, { text: "turn the lamp on.", complete: true }, { text: "now" }]);
    const decoder = moonshineDecoder(stream, (kind, attrs) => events.push([kind, attrs?.text]));

    for (let i = 0; i < 3; i += 1) decoder.audio(new Float32Array(320), 16_000);
    decoder.finish();

    expect(events).toEqual([
      ["partial", "turn the"],
      ["partial", "turn the lamp on."],
      ["final", "turn the lamp on."],
      ["partial", "now"],
      ["final", "now"],
    ]);
    expect(stream.closed).toBe(true);
  });
});

const SHA = "0".repeat(64);
const fileRow = (file: string) => ({ id: file, url: "https://example.test/m", urlChecked: "-", sha256: SHA, bytes: 1, licence: "MIT", licenceSource: "-", hosts: ["server" as const], file });

let scratch: string | undefined;
afterEach(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = undefined;
});

function fakeWorker() {
  const handle = {
    terminated: 0,
    port: { postMessage: () => undefined, onMessage: (_l: (m: FromWorker) => void) => undefined, onError: (_l: (e: Error) => void) => undefined, onExit: () => undefined },
    terminate: () => ((handle.terminated += 1), Promise.resolve()),
  };
  return handle;
}

describe("loadMoonshine", () => {
  it("fails before starting a worker when a pinned model file is missing", () => {
    scratch = mkdtempSync(join(tmpdir(), "moonshine-load-"));
    mkdirSync(join(scratch, "m"));
    writeFileSync(join(scratch, "m", "encoder.ort"), "");
    const models: ModelsRule = { diskFloorGiB: 20, models: [fileRow("m/encoder.ort"), fileRow("m/tokenizer.bin")] };
    let spawned = 0;
    const deps: MoonshineStartDeps = { spawn: () => ((spawned += 1), fakeWorker()), waitLoaded: () => undefined };

    expect(() => loadMoonshine({ model: "m", arch: "small-streaming" }, { modelDir: scratch ?? "", models, terms: [] }, deps)).toThrow(/m\/tokenizer\.bin/);
    expect(spawned).toBe(0);
  });

  it("hands the worker every pinned file in the model's directory by its canonical name", () => {
    scratch = mkdtempSync(join(tmpdir(), "moonshine-load-"));
    mkdirSync(join(scratch, "m"));
    for (const name of ["encoder.ort", "tokenizer.bin"]) writeFileSync(join(scratch, "m", name), "");
    const models: ModelsRule = { diskFloorGiB: 20, models: [fileRow("m/encoder.ort"), fileRow("m/tokenizer.bin"), fileRow("other/encoder.ort")] };
    const inits: MoonshineInit[] = [];
    const deps: MoonshineStartDeps = { spawn: (init) => (inits.push(init), fakeWorker()), waitLoaded: () => undefined };

    loadMoonshine({ model: "m", arch: "small-streaming" }, { modelDir: scratch, models, terms: [] }, deps);

    expect(inits[0]?.files.map(([name]) => name)).toEqual(["encoder.ort", "tokenizer.bin"]);
    expect(inits[0]?.arch).toBe(4);
  });
});

describe("startMoonshine", () => {
  const init = (): MoonshineInit => ({ files: [], arch: 4, updateInterval: 0.5, loaded: new SharedArrayBuffer(4) });

  it("terminates the worker when the model fails to load", () => {
    const worker = fakeWorker();
    const deps: MoonshineStartDeps = { spawn: () => worker, waitLoaded: () => { throw new Error("moonshine: the model failed to load in its worker"); } };

    expect(() => startMoonshine(init(), deps)).toThrow(/failed to load/);
    expect(worker.terminated).toBe(1);
  });

  it("terminates the worker at dispose", async () => {
    const worker = fakeWorker();

    await startMoonshine(init(), { spawn: () => worker, waitLoaded: () => undefined }).dispose();

    expect(worker.terminated).toBe(1);
  });
});
