import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { decodeWav, encodeWav } from "@titan-design/speech-tts";
import type { Command } from "commander";
import { AEC3_SAMPLE_RATE, aec3, type Aec3Factory } from "./aec3.js";

/** A stored `none` take: the raw mic and the reference the speaker rendered, on one 48 kHz sample clock. */
export const TAKE_MIC = "mic.wav";
export const TAKE_REFERENCE = "ref.wav";
export const TAKE_AEC3 = "aec3.wav";

export interface Aec3OfflineDeps {
  write: (line: string) => void;
  factory?: Aec3Factory;
}

const PERIOD = AEC3_SAMPLE_RATE / 100;

async function readTakeTrack(dir: string, name: string): Promise<Float32Array> {
  const audio = decodeWav(await readFile(join(dir, name)));
  if (audio.sampleRate !== AEC3_SAMPLE_RATE) throw new Error(`${name}: AEC3 runs at ${AEC3_SAMPLE_RATE} Hz, not ${audio.sampleRate}`);
  return audio.samples;
}

/** Re-runs AEC3 over a take as fast as it computes, one 10 ms period of reference ahead of each mic period. */
export async function aec3Offline(dir: string, deps: Aec3OfflineDeps): Promise<void> {
  const [mic, reference] = await Promise.all([readTakeTrack(dir, TAKE_MIC), readTakeTrack(dir, TAKE_REFERENCE)]);
  const canceller = await aec3({ factory: deps.factory });
  const out = new Float32Array(mic.length);
  for (let at = 0; at + PERIOD <= mic.length; at += PERIOD) {
    canceller.render(reference.subarray(at, at + PERIOD));
    out.set(canceller.capture(mic.subarray(at, at + PERIOD)), at);
  }
  const cost = canceller.msPerFrame();
  const { underflows } = canceller.stats();
  canceller.free();
  const path = join(dir, TAKE_AEC3);
  await writeFile(path, encodeWav({ samples: out, sampleRate: AEC3_SAMPLE_RATE }));
  deps.write(`aec3 ${path}: ${cost.n} frames, ${cost.p50?.toFixed(3)} ms p50, ${cost.p95?.toFixed(3)} ms p95 per 10 ms frame, ${underflows} underflows`);
}

export function addAec3Offline(rig: Command, deps: Aec3OfflineDeps): void {
  rig
    .command("aec3-offline")
    .description(`Re-run AEC3 on a stored none take (${TAKE_MIC} and ${TAKE_REFERENCE}) and write ${TAKE_AEC3} beside them`)
    .requiredOption("--take <dir>", "take directory")
    .action((opts: { take: string }) => aec3Offline(opts.take, deps));
}
