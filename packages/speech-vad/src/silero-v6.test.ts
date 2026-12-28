import { beforeEach, describe, expect, it, vi } from "vitest";

import { createSileroVad, VAD_FRAME_SAMPLES } from "./index.js";

interface FakeTensor {
  readonly type: string;
  readonly data: Float32Array | BigInt64Array;
  readonly dims: readonly number[];
}

const calls: Record<string, FakeTensor>[] = [];

// The fake session returns the state it was fed plus one, so each call's state input names the call it came from.
vi.mock("onnxruntime-node", () => ({
  Tensor: class {
    constructor(
      readonly type: string,
      readonly data: Float32Array | BigInt64Array,
      readonly dims: readonly number[],
    ) {}
  },
  InferenceSession: {
    create: () =>
      Promise.resolve({
        run: (feeds: Record<string, FakeTensor>) => {
          calls.push(feeds);
          const prev = feeds.state.data;
          const stateN = { type: "float32", data: new Float32Array(prev.length).map((_, i) => Number(prev[i]) + 1) };
          return Promise.resolve({ output: { type: "float32", data: Float32Array.of(0.75) }, stateN });
        },
      }),
  },
}));

const CONTEXT = 64;
const STATE_LEN = 2 * 1 * 128;

/** A frame whose sample i is (base + i) / 32768 once scaled, so every input position is traceable. */
const ramp = (base: number) => Int16Array.from({ length: VAD_FRAME_SAMPLES }, (_, i) => base + i);
const scaled = (pcm: Int16Array) => Float32Array.from(pcm, (v) => v / 32768);
const input = (call: number) => calls[call].input.data;

describe("createSileroVad v6 with a fake session", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it("prefixes each frame with the last 64 samples of the frame before it", async () => {
    const vad = createSileroVad({ version: "v6", modelPath: "unused.onnx" });
    const first = ramp(1000);
    const second = ramp(5000);

    await vad.process(first);
    await vad.process(second);

    expect(calls[0].input.dims).toEqual([1, CONTEXT + VAD_FRAME_SAMPLES]);
    expect(input(0).slice(0, CONTEXT)).toEqual(new Float32Array(CONTEXT));
    expect(input(0).slice(CONTEXT)).toEqual(scaled(first));
    expect(input(1).slice(0, CONTEXT)).toEqual(scaled(first).slice(VAD_FRAME_SAMPLES - CONTEXT));
    expect(input(1).slice(CONTEXT)).toEqual(scaled(second));
  });

  it("feeds the state returned by one call into the next as [2,1,128] with a 16 kHz int64 rate", async () => {
    const vad = createSileroVad({ version: "v6", modelPath: "unused.onnx" });

    const prob = await vad.process(ramp(0));
    await vad.process(ramp(0));

    expect(prob).toBe(0.75);
    expect(calls[0].state.dims).toEqual([2, 1, 128]);
    expect(calls[0].state.data).toEqual(new Float32Array(STATE_LEN));
    expect(calls[1].state.data).toEqual(new Float32Array(STATE_LEN).fill(1));
    expect(calls[0].sr.data).toEqual(BigInt64Array.of(16000n));
    expect(calls[0].sr.dims).toEqual([]);
  });

  it("reset() zeroes both the state and the carried context", async () => {
    const vad = createSileroVad({ version: "v6", modelPath: "unused.onnx" });
    await vad.process(ramp(1000));
    await vad.process(ramp(2000));

    vad.reset();
    await vad.process(ramp(3000));

    expect(calls[2].state.data).toEqual(new Float32Array(STATE_LEN));
    expect(input(2).slice(0, CONTEXT)).toEqual(new Float32Array(CONTEXT));
  });

  it("rejects a frame that is not 512 samples", async () => {
    const vad = createSileroVad({ version: "v6", modelPath: "unused.onnx" });

    await expect(vad.process(new Int16Array(VAD_FRAME_SAMPLES + CONTEXT))).rejects.toThrow(/512 samples/);
  });

  it("keeps the v4 session when no version is given", async () => {
    const vad = createSileroVad({ modelPath: "unused.onnx" });

    await expect(vad.process(ramp(0))).rejects.toThrow();
    expect(calls[0]).toHaveProperty("h");
  });
});
