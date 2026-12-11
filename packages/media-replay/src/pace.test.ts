import { describe, expect, it } from "vitest";
import { paceFrames, type PacedFrame, type PaceTracks } from "./pace.js";

const MS = 1_000_000n;

/** A clock that only moves when slept on, and wakes `lateNs` after every requested time. */
function lateClock(lateNs: bigint) {
  let now = 1_000n * MS;
  return {
    start: now,
    clock: () => now,
    sleep: (ns: bigint) => {
      now += ns + lateNs;
      return Promise.resolve();
    },
  };
}

async function collect(iter: AsyncIterable<PacedFrame>): Promise<PacedFrame[]> {
  const out: PacedFrame[] = [];
  for await (const frame of iter) out.push(frame);
  return out;
}

const seconds = (s: number) => ({ samples: new Float32Array(16_000 * s).fill(0.1), sampleRate: 16_000 });

describe("paceFrames", () => {
  it("schedules frame 100 at start + 2 s and reports 3 ms lateness when every sleep runs 3 ms late", async () => {
    const fake = lateClock(3n * MS);

    const frames = await collect(paceFrames({ audio: seconds(3) }, { ...fake, tailSilenceUs: 0 }));

    const frame = frames[100]!;
    expect(frame.t_us).toBe(2_000_000);
    expect(frame.scheduled_ns).toBe(fake.start + 2_000n * MS);
    expect(frame.lateness_ns).toBe(3n * MS);
  });

  it("cuts 16 kHz audio into 320-sample frames and appends the tail as silent frames", async () => {
    const frames = await collect(paceFrames({ audio: seconds(1) }, { realtime: false, tailSilenceUs: 100_000 }));

    expect(frames).toHaveLength(55);
    expect(frames.every((f) => f.kind === "audio" && f.samples.length === 320)).toBe(true);
    const tail = frames.slice(50);
    expect(tail.every((f) => f.kind === "audio" && f.tail && f.samples.every((s) => s === 0))).toBe(true);
  });

  it("merges audio and video tracks into t_us order", async () => {
    const grey = (t_us: number) => ({ t_us, width: 2, height: 2, data: new Uint8Array(4) });
    const tracks: PaceTracks = { audio: { samples: new Float32Array(320 * 3), sampleRate: 16_000 }, video: [grey(0), grey(33_333)] };

    const frames = await collect(paceFrames(tracks, { realtime: false, tailSilenceUs: 0 }));

    expect(frames.map((f) => `${f.kind}@${f.t_us}`)).toEqual(["audio@0", "video@0", "audio@20000", "video@33333", "audio@40000"]);
  });

  it("never sleeps and reports zero lateness when not real time", async () => {
    let slept = 0;
    const sleep = () => {
      slept++;
      return Promise.resolve();
    };

    const frames = await collect(paceFrames({ audio: seconds(1) }, { realtime: false, sleep }));

    expect(slept).toBe(0);
    expect(frames.every((f) => f.lateness_ns === 0n)).toBe(true);
  });
});
