import { describe, expect, it } from "vitest";
import { FRAMES, MEL_BINS } from "./features.js";
import { loadOrtSession } from "./ort-session.js";

interface Feed {
  input_features: { data: Float32Array; dims: readonly number[] };
}

function fakeOrt(output: unknown, feeds: Feed[]) {
  class Tensor {
    constructor(
      readonly type: string,
      readonly data: Float32Array,
      readonly dims: readonly number[],
    ) {}
  }
  const session = {
    outputNames: ["logits"],
    run: (feed: Feed) => {
      feeds.push(feed);
      return Promise.resolve({ logits: output });
    },
  };
  class InferenceSession {
    static create = () => Promise.resolve(session);
  }
  return { Tensor, InferenceSession };
}

describe("loadOrtSession", () => {
  it("feeds input_features as a 1 x 80 x 800 tensor and reads the first output value", async () => {
    const feeds: Feed[] = [];
    const ort = fakeOrt({ data: Float32Array.of(0.25) }, feeds);
    const score = await loadOrtSession("model.onnx", () => Promise.resolve(ort));

    const probability = await score(new Float32Array(MEL_BINS * FRAMES));

    expect(probability).toBe(0.25);
    expect(feeds[0]?.input_features.dims).toEqual([1, 80, 800]);
  });

  it("rejects an output that is not a float32 tensor", async () => {
    const score = await loadOrtSession("model.onnx", () => Promise.resolve(fakeOrt({ data: [1] }, [])));

    await expect(score(new Float32Array(MEL_BINS * FRAMES))).rejects.toThrow(/not a float32 tensor/);
  });

  it("names the install command when onnxruntime-node is absent", async () => {
    await expect(loadOrtSession("model.onnx", () => Promise.reject(new Error("missing")))).rejects.toThrow(
      /npm i onnxruntime-node/,
    );
  });
});
