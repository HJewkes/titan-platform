// Real-model checks for every Silero session, run only on request because no model is committed. They all live in
// this one file: two vitest thread workers loading onnxruntime-node at once abort the process.
//
// SPEECH_VAD_SMOKE_MODEL=<Silero v4 silero_vad.onnx> SPEECH_VAD_SMOKE_ORIGINAL=<original vad.ts> \
//   pnpm vitest run silero-v4.smoke
//
// The v6.3 checks (last describe) need a model directory holding silero-vad-v6.3.onnx and the perception corpus root;
// with SPEECH_VAD_SMOKE_MODEL also set they log a first v4 against v6.3 comparison on the same clip:
//
// TITAN_TEST_HOST_STATE=1 PERCEPTION_MODEL_DIR=<dir> PERCEPTION_CORPUS_DIR=<root> pnpm vitest run silero-v4.smoke
//
// The first describe is the original contract test, ported unchanged apart from the import path and the model path
// option: the REAL onnxruntime-node session against the model with deterministic silence input — proving the ONNX
// plumbing and recurrent state threading without needing a real speech fixture.
//
// The second is parity of this port against the module it was ported from, on one synthetic clip. The original is
// copied under this package's node_modules so its own `import('onnxruntime-node')` resolves to the same runtime as
// the port; the comparison is of the code, not of two runtimes.
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type * as Port from "./silero-v4.js";
import { createSileroVad, VAD_FRAME_SAMPLES, type Vad } from "./silero-v4.js";
import { createSileroVadV6 } from "./silero-v6.js";

// Native import plus model load is CPU-bound and took a per-test 5 s budget over under
// full-suite load. One warmed session serves every case; reset() gives each a zero state.
const SESSION_LOAD_TIMEOUT_MS = 60_000;
const modelPath = process.env.SPEECH_VAD_SMOKE_MODEL;
const originalPath = process.env.SPEECH_VAD_SMOKE_ORIGINAL;

describe.skipIf(!modelPath)('createSileroVad', () => {
  let vad: Vad;

  beforeAll(async () => {
    vad = createSileroVad({ modelPath: modelPath! });
    await vad.process(new Int16Array(VAD_FRAME_SAMPLES));
  }, SESSION_LOAD_TIMEOUT_MS);

  beforeEach(() => {
    vad.reset();
  });

  it('returns a finite low probability for repeated silence frames', async () => {
    const silence = new Int16Array(VAD_FRAME_SAMPLES); // all zeros
    for (let i = 0; i < 5; i += 1) {
      const prob = await vad.process(silence);
      expect(Number.isFinite(prob)).toBe(true);
      expect(prob).toBeGreaterThanOrEqual(0);
      expect(prob).toBeLessThanOrEqual(1);
      expect(prob).toBeLessThan(0.5);
    }
  });

  it('throws on a wrong-length frame', async () => {
    await expect(vad.process(new Int16Array(VAD_FRAME_SAMPLES - 1))).rejects.toThrow(/512 samples/);
  });

  it('reset() clears recurrent state without throwing', async () => {
    await vad.process(new Int16Array(VAD_FRAME_SAMPLES));
    expect(() => vad.reset()).not.toThrow();
    const prob = await vad.process(new Int16Array(VAD_FRAME_SAMPLES));
    expect(prob).toBeLessThan(0.5);
  });
});

const SAMPLE_RATE = 16_000;
const TOLERANCE = 1e-6;
const stagingDir = fileURLToPath(new URL("../node_modules/.smoke-original/", import.meta.url));

/** Deterministic LCG noise in [-1, 1), so the clip is identical on every run. */
function noise(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 31 - 1;
  };
}

/** One second of silence, two seconds of a syllable-rate modulated harmonic voice over noise, one of silence. */
function syntheticClip(): Int16Array {
  const rand = noise(7);
  const out = new Int16Array(SAMPLE_RATE * 4);
  for (let i = SAMPLE_RATE; i < SAMPLE_RATE * 3; i += 1) {
    const t = i / SAMPLE_RATE;
    const f0 = 140 + 30 * Math.sin(2 * Math.PI * 0.7 * t);
    const envelope = 0.5 + 0.5 * Math.sin(2 * Math.PI * 4 * t);
    let voice = 0;
    for (let k = 1; k <= 12; k += 1) voice += Math.sin(2 * Math.PI * f0 * k * t) / k;
    out[i] = Math.round(4000 * envelope * voice + 300 * rand());
  }
  return out;
}

async function probabilities(vad: Vad, clip: Int16Array): Promise<number[]> {
  const probs: number[] = [];
  for (let off = 0; off + VAD_FRAME_SAMPLES <= clip.length; off += VAD_FRAME_SAMPLES) {
    probs.push(await vad.process(clip.subarray(off, off + VAD_FRAME_SAMPLES)));
  }
  return probs;
}

async function loadOriginal(path: string): Promise<(opts: { modelPath: string }) => Vad> {
  mkdirSync(stagingDir, { recursive: true });
  const staged = join(stagingDir, "vad.ts");
  copyFileSync(path, staged);
  const original: typeof Port = await import(pathToFileURL(staged).href);
  return original.createSileroVad;
}

describe.skipIf(!modelPath || !originalPath)("Silero v4 port against its original", () => {
  afterAll(() => rmSync(stagingDir, { recursive: true, force: true }));

  it(
    "gives the same per-frame probabilities to 1e-6 on a synthetic clip",
    async () => {
      const clip = syntheticClip();
      const createOriginal = await loadOriginal(originalPath!);

      const ported = await probabilities(createSileroVad({ modelPath: modelPath! }), clip);
      const original = await probabilities(createOriginal({ modelPath: modelPath! }), clip);

      const diffs = ported.map((p, i) => Math.abs(p - original[i]));
      const maxDiff = Math.max(...diffs);
      console.log(`frames ${ported.length}, max |diff| ${maxDiff}, max p ${Math.max(...ported).toFixed(4)}`);
      expect(original).toHaveLength(ported.length);
      expect(maxDiff).toBeLessThanOrEqual(TOLERANCE);
    },
    SESSION_LOAD_TIMEOUT_MS,
  );
});

// A generated (TTS) clip from the perception corpus, addressed by content hash: "So the bracket is loose." in three
// labelled spoken spans, with digital silence (all-zero samples) everywhere else.
const SPEECH_CLIP_SHA256 = "48f58747d0094f683c4a250fe95354d00040dd90966993431ca1013a76ff9abe";
const SPOKEN_MS: readonly (readonly [number, number])[] = [
  [300, 720],
  [1020, 1740],
  [2340, 2980],
];
const FRAME_MS = (VAD_FRAME_SAMPLES / SAMPLE_RATE) * 1000;
const modelDir = process.env.PERCEPTION_MODEL_DIR;
const corpusDir = process.env.PERCEPTION_CORPUS_DIR;

/** The PCM samples of a 16-bit mono WAV, found by walking its RIFF chunks to "data". */
function readWavPcm(path: string): Int16Array {
  const bytes = readFileSync(path);
  for (let off = 12; off + 8 <= bytes.length; ) {
    const size = bytes.readUInt32LE(off + 4);
    if (bytes.toString("ascii", off, off + 4) === "data") {
      const pcm = bytes.subarray(off + 8, off + 8 + size);
      return new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength));
    }
    off += 8 + size + (size % 2);
  }
  throw new Error(`no data chunk in ${path}`);
}

// Silence frames start this long after the last span, past the model's own decay; the leading silence has none.
const SILENCE_AFTER_SPEECH_MS = 320;
// Labelled spans start at the TTS word onset, where the first frame or two are still rising; most frames clear 0.9.
const MIN_CONFIDENT_SPEECH_SHARE = 0.85;

/** Indexes of frames lying wholly inside a spoken span (speech) or wholly in silence away from speech. */
function frameClasses(frames: number): { speech: number[]; silence: number[] } {
  const speech: number[] = [];
  const silence: number[] = [];
  const tailFrom = SPOKEN_MS[SPOKEN_MS.length - 1][1] + SILENCE_AFTER_SPEECH_MS;
  for (let i = 0; i < frames; i += 1) {
    const [t0, t1] = [i * FRAME_MS, (i + 1) * FRAME_MS];
    if (SPOKEN_MS.some(([a, b]) => t0 >= a && t1 <= b)) speech.push(i);
    if (t1 <= SPOKEN_MS[0][0] || t0 >= tailFrom) silence.push(i);
  }
  return { speech, silence };
}

/** Logged, not asserted: the PX-11 bench decides what a v4 against v6.3 difference means. */
function logComparison(v4: number[], v6: number[]): void {
  const meanAbsDiff = v4.reduce((sum, p, i) => sum + Math.abs(p - v6[i]), 0) / v4.length;
  const disagree = v4.filter((p, i) => p >= 0.5 !== v6[i] >= 0.5).length;
  console.log(`v4 vs v6.3: frames ${v4.length}, mean |diff| ${meanAbsDiff.toFixed(4)}, disagree at 0.5: ${disagree}`);
}

describe.skipIf(!modelDir || !corpusDir)("Silero v6.3 on a generated speech clip", () => {
  let clip: Int16Array;
  let v6: number[];

  beforeAll(async () => {
    clip = readWavPcm(join(corpusDir!, "blobs", "sha256", SPEECH_CLIP_SHA256.slice(0, 2), `${SPEECH_CLIP_SHA256}.wav`));
    v6 = await probabilities(createSileroVadV6({ modelPath: join(modelDir!, "silero-vad-v6.3.onnx") }), clip);
  }, SESSION_LOAD_TIMEOUT_MS);

  it("scores speech frames over 0.9 and every digital-silence frame under 0.1", () => {
    const { speech, silence } = frameClasses(v6.length);
    const confident = speech.filter((i) => v6[i] > 0.9);
    const spanPeaks = SPOKEN_MS.map(([a, b]) => Math.max(...speech.filter((i) => i * FRAME_MS >= a && i * FRAME_MS < b).map((i) => v6[i])));
    console.log(`v6.3: speech ${confident.length}/${speech.length} over 0.9, silence max ${Math.max(...silence.map((i) => v6[i])).toFixed(4)} over ${silence.length}`);

    expect(confident.length / speech.length).toBeGreaterThanOrEqual(MIN_CONFIDENT_SPEECH_SHARE);
    for (const peak of spanPeaks) expect(peak).toBeGreaterThan(0.9);
    for (const i of silence) expect(v6[i]).toBeLessThan(0.1);
  });

  it.skipIf(!modelPath)(
    "logs v4 against v6.3 on the same clip",
    async () => {
      logComparison(await probabilities(createSileroVad({ modelPath: modelPath! }), clip), v6);
    },
    SESSION_LOAD_TIMEOUT_MS,
  );
});
