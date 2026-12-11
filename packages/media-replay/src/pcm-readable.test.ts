import { describe, expect, it } from "vitest";
import { toInt16 } from "./dsp.js";
import { paceFrames, pcmReadable } from "./pace.js";

async function readAll(stream: AsyncIterable<unknown>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    if (!Buffer.isBuffer(chunk)) throw new Error("expected a byte stream, got an object chunk");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

describe("pcmReadable", () => {
  it("delivers int16 little-endian bytes equal to toInt16 of the input", async () => {
    const input = Float32Array.from({ length: 640 }, (_, i) => Math.sin(i / 7) * 0.8);
    const frames = paceFrames(
      { audio: { samples: input, sampleRate: 16_000 }, video: [{ t_us: 0, width: 1, height: 1, data: new Uint8Array(1) }] },
      { realtime: false, tailSilenceUs: 0 },
    );

    const bytes = await readAll(pcmReadable(frames));

    const expected = toInt16(input);
    expect(bytes.length).toBe(expected.length * 2);
    const got = Array.from({ length: expected.length }, (_, i) => bytes.readInt16LE(i * 2));
    expect(got).toEqual(Array.from(expected));
  });
});
