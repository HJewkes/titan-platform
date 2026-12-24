import { describe, expect, it } from "vitest";
import {
  FRAMES,
  lastWindow,
  loadWhisperFeatures,
  MEL_BINS,
  SAMPLE_RATE,
  smartTurnFeatures,
  WINDOW_SAMPLES,
  type FeatureExtractor,
} from "./features.js";

function ramp(seconds: number): Float32Array {
  return Float32Array.from({ length: seconds * SAMPLE_RATE }, (_, i) => 0.1 + (i % 100) / 1000);
}

function capturingExtractor(): { extract: FeatureExtractor; seen: Float32Array[] } {
  const seen: Float32Array[] = [];
  const extract: FeatureExtractor = (window) => {
    seen.push(window);
    return Promise.resolve(new Float32Array(MEL_BINS * FRAMES));
  };
  return { extract, seen };
}

describe("lastWindow", () => {
  it("left-pads a 3 s input to 8 s so the zeros come first and the speech ends the window", () => {
    const input = ramp(3);

    const window = lastWindow(input);

    expect(window).toHaveLength(WINDOW_SAMPLES);
    expect(window.subarray(0, 5 * SAMPLE_RATE).every((x) => x === 0)).toBe(true);
    expect(Array.from(window.subarray(5 * SAMPLE_RATE))).toEqual(Array.from(input));
  });

  it("keeps the last 8 s of a 10 s input", () => {
    const input = Float32Array.from({ length: 10 * SAMPLE_RATE }, (_, i) => i);

    const window = lastWindow(input);

    expect(window[0]).toBe(2 * SAMPLE_RATE);
    expect(window.at(-1)).toBe(input.at(-1));
  });
});

describe("smartTurnFeatures", () => {
  it("hands the extractor a left-padded 8 s window, normalised over the padding too", async () => {
    const { extract, seen } = capturingExtractor();

    await smartTurnFeatures(ramp(3), extract);

    const [window] = seen;
    expect(window).toHaveLength(WINDOW_SAMPLES);
    const padding = window?.subarray(0, 5 * SAMPLE_RATE) ?? new Float32Array();
    expect(new Set(padding).size).toBe(1);
    expect(padding[0]).toBeLessThan(-0.5);
    const mean = Array.from(window ?? []).reduce((sum, x) => sum + x, 0) / WINDOW_SAMPLES;
    expect(Math.abs(mean)).toBeLessThan(1e-4);
  });

  it("normalises the window to zero mean and unit variance before the extractor sees it", async () => {
    const { extract, seen } = capturingExtractor();
    const loud = ramp(8).map((x) => 5 * x + 2);

    await smartTurnFeatures(loud, extract);

    const window = Array.from(seen[0] ?? []);
    const mean = window.reduce((sum, x) => sum + x, 0) / window.length;
    const variance = window.reduce((sum, x) => sum + (x - mean) ** 2, 0) / window.length;
    expect(mean).toBeCloseTo(0, 4);
    expect(variance).toBeCloseTo(1, 3);
  });

  it("rejects an extractor whose output is not 80 bins by 800 frames", async () => {
    const short: FeatureExtractor = () => Promise.resolve(new Float32Array(80 * 3000));

    await expect(smartTurnFeatures(ramp(1), short)).rejects.toThrow(/expected 80 x 800/);
  });
});

describe("loadWhisperFeatures", () => {
  it("names the install command when transformers.js is absent", async () => {
    const missing = () => Promise.reject(new Error("Cannot find package"));

    await expect(loadWhisperFeatures(missing)).rejects.toThrow(/npm i @huggingface\/transformers/);
  });

  it("configures the Whisper extractor for an 8 s chunk of 80 bins", async () => {
    const configs: Record<string, unknown>[] = [];
    // Called with new, as the real class is; a constructor that returns a function yields that function.
    function FakeExtractor(config: Record<string, unknown>) {
      configs.push(config);
      return () => Promise.resolve({ input_features: { data: new Float32Array(MEL_BINS * FRAMES) } });
    }

    await loadWhisperFeatures(() => Promise.resolve({ WhisperFeatureExtractor: FakeExtractor }));

    expect(configs[0]).toMatchObject({ feature_size: 80, chunk_length: 8, n_samples: 128_000, nb_max_frames: 800 });
  });
});
