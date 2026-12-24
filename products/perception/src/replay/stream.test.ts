import { Writable } from "node:stream";
import { toInt16 } from "@titan-design/media-replay";
import { describe, expect, it } from "vitest";
import { fakeClock, memoryLoader, RATE, syntheticClip } from "./fixtures.test-helpers.js";
import { streamClip } from "./stream.js";

function collector(): { out: Writable; bytes: () => Buffer } {
  const chunks: Buffer[] = [];
  const out = new Writable({
    write(chunk: Buffer, _encoding, done) {
      chunks.push(chunk);
      done();
    },
  });
  return { out, bytes: () => Buffer.concat(chunks) };
}

const ONE_SECOND = 1_000_000;
const DEFAULT_TAIL_US = 1_500_000;

describe("replay stream", () => {
  it("writes exactly the clip's duration plus the tail silence as int16 LE, paced on the clip clock", async () => {
    const samples = new Float32Array(RATE).map((_, i) => 0.5 * Math.sin(i / 10));
    const clip = syntheticClip({ id: "gen-tech/one", set: "gen-tech", durationUs: ONE_SECOND, labels: {} });
    const { clock, sleep } = fakeClock();
    const start = clock();
    const { out, bytes } = collector();

    const events = await streamClip({ clip, load: memoryLoader(new Map([[clip.id, { audio: { samples, sampleRate: RATE } }]])), out, realtime: true, clock, sleep });

    const expectedSamples = ((ONE_SECOND + DEFAULT_TAIL_US) * RATE) / 1_000_000;
    expect(bytes().length).toBe(expectedSamples * 2);
    expect(bytes().readInt16LE(200)).toBe(toInt16(samples)[100]);
    expect(bytes().subarray(RATE * 2).every((b) => b === 0)).toBe(true);
    const frames = events.filter((e) => e.kind === "frame");
    expect(frames).toHaveLength(125);
    expect(BigInt(frames.at(-1)!.host_ns) - start).toBe(2_480_000_000n);
    expect(events[0]).toMatchObject({ kind: "note", attrs: { clip: clip.id } });
  });
});
