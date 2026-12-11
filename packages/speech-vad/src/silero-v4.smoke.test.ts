// Real-model checks, run only on request because no model is committed. Both live in one file: two vitest thread
// workers loading onnxruntime-node at once abort the process.
//
// SPEECH_VAD_SMOKE_MODEL=<Silero v4 silero_vad.onnx> SPEECH_VAD_SMOKE_ORIGINAL=<original vad.ts> \
//   pnpm vitest run silero-v4.smoke
//
// The first describe is the original contract test, ported unchanged apart from the import path and the model path
// option: the REAL onnxruntime-node session against the model with deterministic silence input — proving the ONNX
// plumbing and recurrent state threading without needing a real speech fixture.
//
// The second is parity of this port against the module it was ported from, on one synthetic clip. The original is
// copied under this package's node_modules so its own `import('onnxruntime-node')` resolves to the same runtime as
// the port; the comparison is of the code, not of two runtimes.
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type * as Port from "./silero-v4.js";
import { createSileroVad, VAD_FRAME_SAMPLES, type Vad } from "./silero-v4.js";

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
