import { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ModelsRule } from "../../bench/rules.js";
import { cliTranscriber, wavBytes, type RunProgram } from "./whisper-cli.js";
import { loadWhisper, startWhisperServer, type ServerDeps } from "./whisper-server.js";

const SHA = "0".repeat(64);
const modelRow = (id: string, file: string) => ({ id, url: "https://example.test/m", urlChecked: "-", sha256: SHA, bytes: 1, licence: "MIT", licenceSource: "-", hosts: ["server" as const], file });

let scratch: string | undefined;
afterEach(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = undefined;
});

/** A ChildProcess that exits as soon as it is signalled; no process is started. */
function fakeChild(): ChildProcess & { kills: number } {
  const child = Object.assign(new ChildProcess(), { kills: 0 });
  child.kill = (signal) => {
    child.kills += 1;
    child.emit("exit", null, signal ?? "SIGTERM");
    return true;
  };
  return child;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe("loadWhisper", () => {
  it("fails before starting any server when the Silero model is missing, so no server is left running", () => {
    scratch = mkdtempSync(join(tmpdir(), "whisper-load-"));
    writeFileSync(join(scratch, "ggml-test.bin"), "");
    const models: ModelsRule = { diskFloorGiB: 20, models: [modelRow("whisper-test", "ggml-test.bin"), modelRow("silero-vad-v6.3", "silero-vad-v6.3.onnx")] };
    let started = 0;
    let stopped = 0;
    const start = () => ((started += 1), { baseUrl: Promise.resolve("http://127.0.0.1:1"), pid: () => undefined, stop: () => ((stopped += 1), Promise.resolve()) });

    expect(() => loadWhisper({ model: "whisper-test", bin: "bin" }, { modelDir: scratch ?? "", models, terms: [] }, start)).toThrow(/silero-vad-v6.3/);
    expect(started - stopped).toBe(0);
  });
});

describe("startWhisperServer", () => {
  it("does not spawn the server when stopped before its port is chosen", async () => {
    const port = deferred<number>();
    const spawned: string[] = [];
    const deps: ServerDeps = { freePort: () => port.promise, spawn: (file) => (spawned.push(file), fakeChild()), healthy: () => Promise.resolve() };
    const server = startWhisperServer({ exe: "whisper-server", model: "m.bin", threads: 1 }, deps);

    await server.stop();
    port.resolve(4242);

    await expect(server.baseUrl).rejects.toThrow(/stopped before it started/);
    expect(spawned).toEqual([]);
  });

  it("kills a server that never turns healthy", async () => {
    const child = fakeChild();
    const deps: ServerDeps = { freePort: () => Promise.resolve(4242), spawn: () => child, healthy: () => Promise.reject(new Error("not healthy")) };

    const server = startWhisperServer({ exe: "whisper-server", model: "m.bin", threads: 1 }, deps);

    await expect(server.baseUrl).rejects.toThrow(/not healthy/);
    expect(child.kills).toBe(1);
  });
});

describe("whisper-cli scratch", () => {
  it("removes each segment's scratch directory after a run that succeeds and one that fails", async () => {
    const files: string[] = [];
    let fail = false;
    const run: RunProgram = (_file, args) => {
      files.push(args[args.indexOf("-f") + 1] ?? "");
      return fail ? Promise.reject(new Error("exit 1")) : Promise.resolve("ok");
    };
    const transcribe = cliTranscriber({ exe: "whisper-cli", model: "m.bin", threads: 1 }, run, new Set());

    await transcribe(wavBytes(new Int16Array(16)));
    fail = true;
    await expect(transcribe(wavBytes(new Int16Array(16)))).rejects.toThrow("exit 1");

    expect(files).toHaveLength(2);
    expect(files.map((f) => existsSync(dirname(f)))).toEqual([false, false]);
  });
});
