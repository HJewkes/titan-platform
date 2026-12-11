import { beforeEach, describe, expect, it, vi } from "vitest";

import { createSileroVad, VAD_FRAME_SAMPLES } from "./silero-v4.js";

interface FakeTensor {
  readonly type: string;
  readonly data: Float32Array | BigInt64Array;
  readonly dims: readonly number[];
}

const calls: Record<string, FakeTensor>[] = [];

// The fake session echoes state shifted by a constant, so each call's h/c inputs name the call they came from.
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
          const shift = (t: FakeTensor, by: number) => ({
            type: "float32",
            data: new Float32Array(t.data.length).map((_, i) => Number(t.data[i]) + by),
          });
          const output = { type: "float32", data: Float32Array.of(0.25) };
          return Promise.resolve({ output, hn: shift(feeds.h, 1), cn: shift(feeds.c, 2) });
        },
      }),
  },
}));

const STATE_LEN = 2 * 1 * 64;
const frame = () => new Int16Array(VAD_FRAME_SAMPLES);
const filled = (value: number) => new Float32Array(STATE_LEN).fill(value);

describe("createSileroVad with a fake session", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it("feeds the state returned by one call into the next, and reset() zeroes it", async () => {
    const vad = createSileroVad({ modelPath: "unused.onnx" });

    await vad.process(frame());
    await vad.process(frame());
    vad.reset();
    await vad.process(frame());

    expect(calls[0].h.data).toEqual(filled(0));
    expect(calls[1].h.data).toEqual(filled(1));
    expect(calls[1].c.data).toEqual(filled(2));
    expect(calls[2].h.data).toEqual(filled(0));
    expect(calls[2].c.data).toEqual(filled(0));
  });

  it("scales int16 by 32768 and sends a 16 kHz int64 rate with [2,1,64] state", async () => {
    const vad = createSileroVad({ modelPath: "unused.onnx" });
    const pcm = frame();
    pcm[0] = 16384;
    pcm[1] = -32768;

    const prob = await vad.process(pcm);

    expect(prob).toBe(0.25);
    expect(calls[0].input.data.slice(0, 2)).toEqual(Float32Array.of(0.5, -1));
    expect(calls[0].input.dims).toEqual([1, VAD_FRAME_SAMPLES]);
    expect(calls[0].sr.data).toEqual(BigInt64Array.of(16000n));
    expect(calls[0].h.dims).toEqual([2, 1, 64]);
  });
});
