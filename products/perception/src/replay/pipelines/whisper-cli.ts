import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SAMPLE_RATE } from "./stt-common.js";

/** The one whisper.cpp build every whisper pipeline runs, a directory in the model directory; the README says how to build it. */
export const WHISPER_CPP_DIR = "whisper.cpp-v1.9.6";

/** That build's `bin` directory, holding `whisper-cli` and `whisper-server`. */
export const WHISPER_CPP_BIN = `${WHISPER_CPP_DIR}/build-cpu/bin`;

/** One segment's WAV bytes in, its text out. */
export type Transcribe = (wav: Uint8Array<ArrayBuffer>) => Promise<string>;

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

/** Runs a program and resolves with its stdout; its pid sits in `live` while it runs, for the resource sampler. */
export type RunProgram = (file: string, args: readonly string[], live: Set<number>) => Promise<string>;

export const runProgram: RunProgram = (file, args, live) =>
  new Promise((resolve, reject) => {
    const child = execFile(file, [...args], { maxBuffer: 16 * 2 ** 20 }, (error, stdout) => {
      if (child.pid !== undefined) live.delete(child.pid);
      if (error) reject(error);
      else resolve(stdout);
    });
    if (child.pid !== undefined) live.add(child.pid);
  });

export interface WhisperCliOptions {
  exe: string;
  model: string;
  threads: number;
  prompt?: string;
  temperatureInc?: number;
}

const temperatureArgs = (inc: number | undefined): string[] => (inc === undefined ? [] : ["--temperature-inc", String(inc)]);

/**
 * One `whisper-cli` process per segment: the model loads every time, as the current listener pays.
 * Each segment gets its own scratch directory, removed whether the run succeeds or fails.
 */
export function cliTranscriber(cli: WhisperCliOptions, run: RunProgram, live: Set<number>): Transcribe {
  return async (wav) => {
    const scratch = await mkdtemp(join(tmpdir(), "whisper-cli-"));
    try {
      const file = join(scratch, "segment.wav");
      await writeFile(file, wav);
      const decode = [...(cli.prompt === undefined ? [] : ["--prompt", cli.prompt]), ...temperatureArgs(cli.temperatureInc)];
      const args = ["-m", cli.model, "-f", file, "-t", String(cli.threads), "-l", "en", "-nt", "-np", ...decode];
      return (await run(cli.exe, args, live)).replace(/\s+/g, " ").trim();
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  };
}
