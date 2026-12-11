import { execFile, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Emit, ReplayPipeline } from "@titan-design/media-replay";
import { z } from "zod";
import { pinnedModelPath, SAMPLE_RATE, sileroFactory, termsPrompt, type SegmentPcm, type SileroSegments, type SttContext } from "./stt-common.js";

const WhisperParams = z.object({
  /** A `bench/models.json` id holding a ggml Whisper model. */
  model: z.string().min(1),
  /** `server`: one warm `whisper-server` child per run. `cli`: one `whisper-cli` process per segment, the cold path. */
  runner: z.enum(["server", "cli"]).default("server"),
  /** Send the terms list as Whisper's initial prompt. */
  prompt: z.boolean().default(false),
  /** The whisper.cpp build's `bin` directory, relative to the model directory. */
  bin: z.string().min(1),
  threads: z.number().int().positive().default(8),
  segmenter: z.record(z.string(), z.number()).optional(),
});

type WhisperParams = z.infer<typeof WhisperParams>;

/** One segment's WAV bytes in, its text out. */
type Transcribe = (wav: Uint8Array<ArrayBuffer>) => Promise<string>;

/** 16-bit mono PCM in a 44-byte RIFF header, the format whisper.cpp reads without ffmpeg. */
export function wavBytes(pcm: Int16Array, sampleRate = SAMPLE_RATE): Uint8Array<ArrayBuffer> {
  const out = Buffer.alloc(44 + pcm.byteLength);
  out.write("RIFF", 0, "ascii");
  out.writeUInt32LE(36 + pcm.byteLength, 4);
  out.write("WAVEfmt ", 8, "ascii");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36, "ascii");
  out.writeUInt32LE(pcm.byteLength, 40);
  Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).copy(out, 44);
  return out;
}

/**
 * The shared Silero segmenter closes each segment (`endpoint`), and its WAV is transcribed into a
 * `final`. Transcription is not awaited on the push path, so a slow engine shows as latency, not
 * as late frames; a failed one becomes a `note` with the error and no `final`.
 */
export function whisperSegments(transcribe: Transcribe, segments: () => SileroSegments) {
  return (emit: Emit): ReplayPipeline => {
    const gate = segments();
    const pending: Promise<void>[] = [];
    const send = (pcm: SegmentPcm) => {
      emit("endpoint", { segment_ms: (pcm.length * 1000) / SAMPLE_RATE });
      pending.push(transcribe(wavBytes(pcm)).then((text) => emit("final", { text }), (error: unknown) => emit("note", { error: String(error) })));
    };
    return {
      push: async (frame) => {
        if (frame.kind !== "audio") return;
        for (const pcm of await gate.push(frame.samples)) send(pcm);
      },
      flush: async () => {
        gate.flush().forEach(send);
        await Promise.all(pending);
      },
    };
  };
}

type Fetch = (url: string, init: { method: string; body: FormData }) => Promise<Response>;

function responseText(body: unknown): string {
  const text: unknown = typeof body === "object" && body !== null ? Reflect.get(body, "text") : undefined;
  if (typeof text !== "string") throw new Error("whisper-server reply has no text");
  return text.trim();
}

/** POSTs each segment to a running `whisper-server` (`/inference`, multipart, JSON reply). The prompt field goes only when given. */
export function serverTranscriber(baseUrl: string, prompt: string | undefined, fetchImpl: Fetch = fetch): Transcribe {
  return async (wav) => {
    const form = new FormData();
    form.set("file", new Blob([wav], { type: "audio/wav" }), "segment.wav");
    form.set("response_format", "json");
    form.set("temperature", "0.0");
    if (prompt !== undefined) form.set("prompt", prompt);
    const response = await fetchImpl(`${baseUrl}/inference`, { method: "POST", body: form });
    if (!response.ok) throw new Error(`whisper-server: HTTP ${response.status} ${await response.text()}`);
    return responseText(await response.json());
  };
}

/** Runs a program and resolves with its stdout; its pid sits in `live` while it runs, for the resource sampler. */
export type RunProgram = (file: string, args: readonly string[], live: Set<number>) => Promise<string>;

const runProgram: RunProgram = (file, args, live) =>
  new Promise((resolve, reject) => {
    const child = execFile(file, [...args], { maxBuffer: 16 * 2 ** 20 }, (error, stdout) => {
      if (child.pid !== undefined) live.delete(child.pid);
      if (error) reject(error);
      else resolve(stdout);
    });
    if (child.pid !== undefined) live.add(child.pid);
  });

/** One `whisper-cli` process per segment: the model loads every time, as the current listener pays. */
export function cliTranscriber(cli: { exe: string; model: string; threads: number; prompt?: string }, run: RunProgram, live: Set<number>): Transcribe {
  const scratch = mkdtempSync(join(tmpdir(), "whisper-cli-"));
  let count = 0;
  return async (wav) => {
    count += 1;
    const file = join(scratch, `segment-${count}.wav`);
    await writeFile(file, wav);
    const args = ["-m", cli.model, "-f", file, "-t", String(cli.threads), "-l", "en", "-nt", "-np", ...(cli.prompt === undefined ? [] : ["--prompt", cli.prompt])];
    try {
      return (await run(cli.exe, args, live)).replace(/\s+/g, " ").trim();
    } finally {
      await rm(file, { force: true });
    }
  };
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (typeof address !== "object" || address === null) throw new Error("no free loopback port");
  return address.port;
}

async function waitHealthy(baseUrl: string, exited: () => string | undefined, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const exit = exited();
    if (exit !== undefined) throw new Error(`whisper-server exited before it was ready: ${exit}`);
    const ok = await fetch(`${baseUrl}/health`).then((r) => r.ok, () => false);
    if (ok) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`whisper-server not healthy after ${timeoutMs} ms`);
}

interface WhisperServerChild {
  baseUrl: Promise<string>;
  pid: () => number | undefined;
  stop: () => Promise<void>;
}

/** One `whisper-server` on a free loopback port; `baseUrl` settles once `/health` answers 200. */
export function startWhisperServer(server: { exe: string; model: string; threads: number }): WhisperServerChild {
  let child: ReturnType<typeof spawn> | undefined;
  let exit: string | undefined;
  let stderr = "";
  const baseUrl = freePort().then(async (port) => {
    child = spawn(server.exe, ["-m", server.model, "--host", "127.0.0.1", "--port", String(port), "-t", String(server.threads)], { stdio: ["ignore", "ignore", "pipe"] });
    child.stderr?.on("data", (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-2000)));
    child.on("exit", (code, signal) => (exit = `code ${code} signal ${signal} ${stderr.trim()}`));
    child.on("error", (error) => (exit = error.message));
    const url = `http://127.0.0.1:${port}`;
    await waitHealthy(url, () => exit, 120_000);
    return url;
  });
  void baseUrl.catch(() => undefined);
  let stopping = false;
  const stop = async () => {
    stopping = true;
    if (!child || exit !== undefined) return;
    const exited = new Promise((resolve) => child?.once("exit", resolve));
    child.kill("SIGTERM");
    await exited;
  };
  // A pid only while the server is up: the sampler's last `ps` runs after dispose.
  return { baseUrl, pid: () => (stopping || exit !== undefined ? undefined : child?.pid), stop };
}

function transcriberFor(params: WhisperParams, paths: { exe: (name: string) => string; model: string }, prompt: string | undefined) {
  if (params.runner === "cli") {
    const live = new Set<number>();
    const transcribe = cliTranscriber({ exe: paths.exe("whisper-cli"), model: paths.model, threads: params.threads, ...(prompt === undefined ? {} : { prompt }) }, runProgram, live);
    return { transcribe, childPids: () => [...live], stop: () => Promise.resolve() };
  }
  const server = startWhisperServer({ exe: paths.exe("whisper-server"), model: paths.model, threads: params.threads });
  const transcribe: Transcribe = async (wav) => serverTranscriber(await server.baseUrl, prompt)(wav);
  const childPids = () => [server.pid()].filter((pid): pid is number => pid !== undefined);
  return { transcribe, childPids, stop: server.stop };
}

/** The `whisper-server` pipeline (a warm server, or `whisper-cli` per segment) from a `bench/pipelines.json` row. */
export function loadWhisper(row: unknown, ctx: SttContext) {
  const params = WhisperParams.parse(row);
  const paths = { exe: (name: string) => join(ctx.modelDir, params.bin, name), model: pinnedModelPath(params.model, ctx.modelDir, ctx.models) };
  const runner = transcriberFor(params, paths, params.prompt ? termsPrompt(ctx.terms) : undefined);
  return {
    create: whisperSegments(runner.transcribe, sileroFactory(ctx, params.segmenter)),
    dispose: runner.stop,
    childPids: runner.childPids,
  };
}
