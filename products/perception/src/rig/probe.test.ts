import { describe, expect, it } from "vitest";
import { spawnPiped } from "./devices.js";
import { FakeProbe } from "./fake-probe.test-helpers.js";
import { encodeDown, encodeFrame, FrameDecoder, startProbe, toHrtime, toUpFrame, type UpFrame } from "./probe.js";
import { ProbeSession } from "./session.js";

const capFrame = (idx: number, samples: number[]): Buffer =>
  encodeFrame("c", { hostAbs: "727017218824583", idx, n: samples.length, status: 0, tsFlags: 7 }, Float32Array.from(samples));

describe("probe frame codec", () => {
  it("decodes a frame split across three pipe chunks and two frames arriving in one chunk", () => {
    const one = capFrame(0, [0.25, -0.5, 1]);
    const two = encodeFrame("e", { what: "started", abs: "1", cont: "2" });
    const three = capFrame(3, [0.125]);
    const decoder = new FrameDecoder();

    const fromSplit = [one.subarray(0, 3), one.subarray(3, 9), one.subarray(9)].flatMap((chunk) => decoder.push(chunk));
    const fromJoined = decoder.push(Buffer.concat([two, three]));

    expect(fromSplit.map((raw) => toUpFrame(raw))).toEqual([
      { type: "cap", header: expect.objectContaining({ idx: 0, n: 3 }), pcm: Float32Array.from([0.25, -0.5, 1]) },
    ]);
    expect(fromJoined.map((raw) => toUpFrame(raw)?.type)).toEqual(["evt", "cap"]);
    expect(decoder.buffered).toBe(0);
  });

  it("refuses a cap frame whose header and PCM length disagree", () => {
    const lying = encodeFrame("c", { hostAbs: "1", idx: 0, n: 4, status: 0, tsFlags: 7 }, Float32Array.from([0, 0, 0]));

    const [raw] = new FrameDecoder().push(lying);

    expect(() => toUpFrame(raw!)).toThrow("cap at idx 0 says n=4 but carries 3 samples");
  });

  it("starts the PCM of an audio frame on a 4-byte boundary from the length field", () => {
    const frame = capFrame(0, [0.5]);

    const newline = frame.indexOf(0x0a);

    expect((newline + 1) % 4).toBe(0);
    expect(frame.readUInt32LE(0)).toBe(frame.length - 4);
  });

  it("writes ASCII type bytes and a JSON body for each command", () => {
    const decoder = new FrameDecoder();

    const frames = decoder.push(Buffer.concat([encodeDown({ type: "gain", db: -20, rampMs: 50 }), encodeDown({ type: "play", id: "r1", pcm: Float32Array.from([0.5]) })]));

    expect(frames).toEqual([
      { typeByte: "G", header: { db: -20, rampMs: 50 } },
      { typeByte: "P", header: { id: "r1" }, pcm: Float32Array.from([0.5]) },
    ]);
  });

  it("maps an absolute host time past 2^53 ns onto hrtime with the clock pair's offset", () => {
    const hrtime = toHrtime("9007199254740993", { abs: "9007199254740000", cont: "9007199264740000" });

    expect(hrtime).toBe(9007199264740993n);
  });
});

describe("probe client", () => {
  it("yields the probe's frames and exits cleanly on quit", async () => {
    const fake = new FakeProbe([]);
    const client = startProbe(() => fake, "audio-probe", ["run"]);
    const seen: UpFrame[] = [];

    for await (const frame of client.frames) {
      seen.push(frame);
      if (seen.length === 4) void client.close();
    }

    expect(seen[0]).toEqual({ type: "evt", header: expect.objectContaining({ what: "hello", protocol: 1 }) });
    expect(seen.at(-1)).toEqual({ type: "evt", header: { what: "bye" } });
    await expect(client.close()).resolves.toBe(0);
    expect(fake.received.map((f) => f.typeByte)).toEqual(["Q"]);
  });

  it("ignores a broken stdin pipe, which would otherwise end the process", () => {
    const fake = new FakeProbe([]);
    startProbe(() => fake, "audio-probe", ["run"]);

    // With no listener, emitting 'error' throws, as it does from the pipe.
    expect(() => fake.stdin.emit("error", new Error("write EPIPE"))).not.toThrow();
    fake.kill();
  });

  // A real child: unheard, its EPIPE is an uncaught exception, which fails the vitest run.
  it("closes with the exit code of a real child that died before quit was written", async () => {
    const client = startProbe(spawnPiped, process.execPath, ["-e", "process.exit(3)"]);
    await new ProbeSession(client, { duck: { db: 0, rampMs: 0 }, resume: { db: 0, rampMs: 0 }, stop: { rampMs: 0 } }).pump();

    await expect(client.close()).resolves.toBe(3);
  });

  it("kills a probe that has not exited by the deadline after quit", async () => {
    const fake = new FakeProbe([], { ignoreQuit: true });
    const client = startProbe(() => fake, "audio-probe", ["run"]);

    const code = await client.close(20);

    expect(code).toBeNull();
  });
});
