// L0 check of the WASM AEC3 build in Node on a synthetic room, run only on request because the speech comes from the
// corpus store. Vitest's setup unsets the perception paths, so pass TITAN_TEST_HOST_STATE=1 as well:
//
// TITAN_TEST_HOST_STATE=1 PERCEPTION_CORPUS_DIR=<root> pnpm vitest run aec3.smoke --no-file-parallelism
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { clipPath, type Clip } from "@titan-design/media-replay";
import { resample } from "@titan-design/speech-stt";
import { decodeWav } from "@titan-design/speech-tts";
import { describe, expect, it } from "vitest";
import { readManifest } from "../corpus/manifest.js";
import { defaultManifestPath } from "../paths.js";
import { AEC3_SAMPLE_RATE, aec3 } from "./aec3.js";

const corpusDir = process.env.PERCEPTION_CORPUS_DIR;
const RATE = AEC3_SAMPLE_RATE;
const FAR_SECONDS = 20;
const WARM_UP_SECONDS = 3;
const NEAR_START_SECONDS = 10;
const PERIOD = RATE / 100;
// A loudspeaker 40 ms away with two later reflections, driven slightly into saturation.
const ROOM_TAPS = [
  { delayMs: 40, gain: 0.6 },
  { delayMs: 47, gain: 0.3 },
  { delayMs: 61, gain: 0.15 },
];
const DRIVE = 1.5;

const lsRead = (): Clip[] => readManifest(defaultManifestPath()).clips.filter((c) => c.set === "ls-read");
const available = (): boolean => corpusDir !== undefined && lsRead().every((c) => existsSync(clipPath(corpusDir, c.sha256, c.ext)));

async function speech48k(clips: Clip[], seconds: number): Promise<Float32Array> {
  const out = new Float32Array(seconds * RATE);
  let at = 0;
  for (const clip of clips) {
    if (at >= out.length) break;
    const audio = resample(decodeWav(await readFile(clipPath(corpusDir!, clip.sha256, clip.ext))), RATE);
    out.set(audio.samples.subarray(0, out.length - at), at);
    at += audio.samples.length;
  }
  return out;
}

function room(far: Float32Array): Float32Array {
  const echo = new Float32Array(far.length);
  for (const { delayMs, gain } of ROOM_TAPS) {
    const lag = Math.round((delayMs * RATE) / 1000);
    for (let i = lag; i < far.length; i++) echo[i]! += gain * far[i - lag]!;
  }
  return echo.map((v) => Math.tanh(DRIVE * v) / DRIVE);
}

/** Feeds the far end and the mic to AEC3 one 10 ms period at a time, as a live loop would. */
async function cancel(reference: Float32Array, mic: Float32Array): Promise<{ out: Float32Array; msP50: number }> {
  const canceller = await aec3();
  const out = new Float32Array(mic.length);
  for (let at = 0; at + PERIOD <= mic.length; at += PERIOD) {
    canceller.render(reference.subarray(at, at + PERIOD));
    out.set(canceller.capture(mic.subarray(at, at + PERIOD)), at);
  }
  const msP50 = canceller.msPerFrame().p50!;
  canceller.free();
  return { out, msP50 };
}

const power = (x: Float32Array, from: number, to: number): number => x.subarray(from, to).reduce((sum, v) => sum + v * v, 0);
// AEC3 hands back each period a little under one period late, so the near-end is projected at its best lag.
const MAX_LAG = 2 * PERIOD;
function alignedGain(out: Float32Array, near: Float32Array, from: number, to: number): { gain: number; lag: number } {
  let best = { gain: 0, lag: 0 };
  for (let lag = 0; lag <= MAX_LAG; lag++) {
    let dot = 0;
    for (let i = from; i < to - MAX_LAG; i++) dot += out[i + lag]! * near[i]!;
    if (dot > best.gain) best = { gain: dot, lag };
  }
  return { gain: best.gain / power(near, from, to - MAX_LAG), lag: best.lag };
}

describe.sequential("AEC3 in WASM on a synthetic room", () => {
  it.skipIf(!available())("cancels at least 15 dB of echo after a 3 s warm-up", async () => {
    const clips = lsRead();
    const far = await speech48k(clips, FAR_SECONDS);
    const echo = room(far);

    const { out, msP50 } = await cancel(far, echo);

    const from = WARM_UP_SECONDS * RATE;
    const erle = 10 * Math.log10(power(echo, from, echo.length) / power(out, from, out.length));
    console.log(`AEC3 L0: ERLE ${erle.toFixed(1)} dB after ${WARM_UP_SECONDS} s; ${msP50.toFixed(3)} ms per 10 ms frame (p50)`);
    expect(erle).toBeGreaterThanOrEqual(15);
  }, 120_000);

  it.skipIf(!available())("keeps a near-end talker over the echo within 6 dB", async () => {
    const clips = lsRead();
    const farSpeaker = clips[0]!.labels.speaker;
    const far = await speech48k(clips.filter((c) => c.labels.speaker === farSpeaker), FAR_SECONDS);
    const near = new Float32Array(far.length);
    const nearStart = NEAR_START_SECONDS * RATE;
    near.set((await speech48k(clips.filter((c) => c.labels.speaker !== farSpeaker), FAR_SECONDS - NEAR_START_SECONDS)), nearStart);
    const mic = room(far).map((v, i) => v + near[i]!);

    const { out } = await cancel(far, mic);

    const { gain, lag } = alignedGain(out, near, nearStart, near.length);
    const lossDb = -20 * Math.log10(gain);
    console.log(`AEC3 L0: near-end loss ${lossDb.toFixed(1)} dB in double talk, output lag ${lag} samples`);
    expect(lossDb).toBeLessThanOrEqual(6);
  }, 120_000);
});
