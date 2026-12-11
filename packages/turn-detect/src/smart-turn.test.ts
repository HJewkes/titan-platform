import { describe, expect, it } from "vitest";
import { FRAMES, MEL_BINS, SAMPLE_RATE, type FeatureExtractor } from "./features.js";
import { smartTurn } from "./smart-turn.js";

const zeroFeatures: FeatureExtractor = () => Promise.resolve(new Float32Array(MEL_BINS * FRAMES));
const oneSecond = new Float32Array(SAMPLE_RATE).fill(0.1);

function detectorReturning(probability: number, threshold?: number) {
  return smartTurn({
    modelPath: "model.onnx",
    loadFeatures: () => Promise.resolve(zeroFeatures),
    loadSession: () => Promise.resolve(() => Promise.resolve(probability)),
    ...(threshold === undefined ? {} : { threshold }),
  });
}

describe("smartTurn", () => {
  it("calls a 0.6 turn complete at threshold 0.5", async () => {
    const detector = await detectorReturning(0.6, 0.5);

    expect(await detector.predict(oneSecond)).toEqual({ probability: 0.6, complete: true });
  });

  it("calls a 0.6 turn incomplete at threshold 0.7", async () => {
    const detector = await detectorReturning(0.6, 0.7);

    expect(await detector.predict(oneSecond)).toEqual({ probability: 0.6, complete: false });
  });

  it("treats a probability equal to the default threshold as incomplete, as Smart Turn's strict cut does", async () => {
    const detector = await detectorReturning(0.5);

    expect((await detector.predict(oneSecond)).complete).toBe(false);
  });

  it("opens the session on the given model path", async () => {
    const opened: string[] = [];

    await smartTurn({
      modelPath: "models/turn.onnx",
      loadFeatures: () => Promise.resolve(zeroFeatures),
      loadSession: (path) => {
        opened.push(path);
        return Promise.resolve(() => Promise.resolve(0));
      },
    });

    expect(opened).toEqual(["models/turn.onnx"]);
  });

  it("refuses a threshold outside [0, 1]", async () => {
    await expect(detectorReturning(0.6, 1.5)).rejects.toThrow(RangeError);
  });

  it("refuses a non-finite probability instead of calling the turn incomplete", async () => {
    const detector = await detectorReturning(Number.NaN);

    await expect(detector.predict(oneSecond)).rejects.toThrow(/non-finite/);
  });
});
