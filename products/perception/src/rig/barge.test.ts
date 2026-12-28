import { describe, expect, it } from "vitest";
import { BargeMachine, bargeDetectors, Downsampler, readBargeRule, streamingDetector, vadRow, type KeywordStep, type VadStep } from "./barge.js";
import type { Take } from "./takes.js";

const TIMING = { duckMs: 200, windowMs: 300, stopMs: 500, stopWindowMs: 1000, resumeMs: 2000, warmupMs: 3000 };
const FRAME_MS = 10;

/** Feeds `ms` of frames at one probability and returns every action they produced. */
function feed(machine: BargeMachine, p: number, ms: number): string[] {
  const actions: string[] = [];
  for (let t = 0; t < ms; t += FRAME_MS) {
    const action = machine.vad(p, FRAME_MS);
    if (action) actions.push(action);
  }
  return actions;
}

/** A machine past its warm-up, so VAD frames count. */
function warmMachine(): BargeMachine {
  const machine = new BargeMachine(TIMING, 0.5);
  feed(machine, 0, TIMING.warmupMs);
  return machine;
}

describe("BargeMachine", () => {
  it("does not duck on 150 ms of speech", () => {
    const machine = warmMachine();

    const actions = [...feed(machine, 0.9, 150), ...feed(machine, 0.1, 500)];

    expect(actions).toEqual([]);
  });

  it("ducks once 200 ms of speech falls inside the 300 ms window", () => {
    const machine = warmMachine();

    expect(feed(machine, 0.9, 190)).toEqual([]);
    expect(feed(machine, 0.9, 10)).toEqual(["duck"]);
  });

  it("does not duck on speech frames scattered thinner than the window allows", () => {
    const machine = warmMachine();
    const actions: string[] = [];

    for (let i = 0; i < 100; i++) actions.push(...feed(machine, 0.9, 10), ...feed(machine, 0.1, 20));

    expect(actions).toEqual([]);
  });

  it("stops after 500 ms more speech following the duck", () => {
    const machine = warmMachine();
    feed(machine, 0.9, 200);

    expect(feed(machine, 0.9, 490)).toEqual([]);
    expect(feed(machine, 0.9, 10)).toEqual(["stop"]);
    expect(feed(machine, 0.9, 3000)).toEqual([]);
  });

  it("resumes after 2 s of silence following a duck, and can duck again", () => {
    const machine = warmMachine();
    feed(machine, 0.9, 200);

    expect(feed(machine, 0.1, 1990)).toEqual([]);
    expect(feed(machine, 0.1, 10)).toEqual(["resume"]);
    expect(feed(machine, 0.9, 200)).toEqual(["duck"]);
  });

  it("stops on a keyword hit during the warm-up", () => {
    const machine = new BargeMachine(TIMING, 0.5);
    feed(machine, 0, 1000);

    expect(machine.keyword()).toBe("stop");
    expect(machine.keyword()).toBeUndefined();
  });

  it("ignores VAD speech during the warm-up, including the lead before the reply", () => {
    const machine = new BargeMachine(TIMING, 0.5, 500);

    expect(feed(machine, 0.9, 3500)).toEqual([]);
    expect(feed(machine, 0.9, 200)).toEqual(["duck"]);
  });
});

describe("Downsampler", () => {
  it("gives the same 16 kHz stream whether fed in one block or in odd-sized pieces", () => {
    const tone = Float32Array.from({ length: 4800 }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / 48_000));
    const whole = new Downsampler(48_000, 16_000).push(tone);
    const pieces = new Downsampler(48_000, 16_000);
    const parts: number[] = [];

    for (let at = 0; at < tone.length; at += 509) parts.push(...pieces.push(tone.subarray(at, at + 509)));

    expect(parts.length).toBe(whole.length);
    const worst = parts.reduce((max, v, i) => Math.max(max, Math.abs(v - whole[i]!)), 0);
    expect(worst).toBeLessThan(1e-5);
  });
});

/** A VAD whose probability is the frame's peak level, settling on a later microtask as Silero does. */
function levelVad(): VadStep & { resets: number } {
  const vad = {
    resets: 0,
    process: (frame: Int16Array) => Promise.resolve(frame.reduce((max, v) => Math.max(max, Math.abs(v)), 0) / 32767),
    reset: () => void vad.resets++,
  };
  return vad;
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe("streamingDetector", () => {
  const BUFFER = 480;
  const loud = new Float32Array(BUFFER).fill(0.9);
  const quiet = new Float32Array(BUFFER);

  it("ducks on sustained speech on a later push than the frames that decided it", async () => {
    const detector = streamingDetector(new BargeMachine({ ...TIMING, warmupMs: 0 }, 0.5), { vad: levelVad() });
    const actions: (string | undefined)[] = [];

    for (let i = 0; i < 40; i++) {
      actions.push(detector.push(loud, { idx: i * BUFFER, hostAbs: "0" }));
      await flush();
    }

    expect(actions.filter(Boolean)).toEqual(["duck"]);
    expect(actions.indexOf("duck")).toBeGreaterThanOrEqual(20);
  });

  it("stops on the very push that completes a keyword, inside the warm-up", () => {
    let calls = 0;
    const keyword: KeywordStep = { accept: () => (++calls === 3 ? ["stop"] : []), reset: () => undefined };
    const detector = streamingDetector(new BargeMachine(TIMING, 0.5), { vad: levelVad(), keyword });

    const actions = [0, 1, 2].map((i) => detector.push(quiet, { idx: i * BUFFER, hostAbs: "0" }));

    expect(actions).toEqual([undefined, undefined, "stop"]);
  });

  it("resets the shared VAD for each new take", () => {
    const vad = levelVad();

    streamingDetector(new BargeMachine(TIMING, 0.5), { vad });
    streamingDetector(new BargeMachine(TIMING, 0.5), { vad });

    expect(vad.resets).toBe(2);
  });
});

describe("rig/bargein.json", () => {
  it("defaults to the v4 row and keeps a v6.3 row to compare it with", () => {
    const rule = readBargeRule();

    expect(vadRow(rule).id).toBe("v4");
    expect(vadRow(rule, "v6.3").version).toBe("v6.3");
    expect(() => vadRow(rule, "v5")).toThrow(/no VAD row v5/);
  });

  it("loads nothing until the first take asks for a detector", () => {
    const lines: string[] = [];

    const factory = bargeDetectors({ env: {}, write: (line) => lines.push(line) });

    expect(factory).toBeTypeOf("function");
    expect(lines).toEqual([]);
    const take: Take = { id: "t1-replyOnly", type: "replyOnly", replyId: "r", replyMs: 9000, volume: "mid", condition: "none" };
    expect(() => factory(take)).toThrow(/bench models fetch --id silero-vad-v4`/);
  });

  it("opens the VAD row the take records, not the rule's default", () => {
    const factory = bargeDetectors({ env: {}, write: () => undefined });
    const take: Take = { id: "t1-replyOnly", type: "replyOnly", replyId: "r", replyMs: 9000, volume: "mid", condition: "none", vad: "v6.3" };

    expect(() => factory(take)).toThrow(/bench models fetch --id silero-vad-v6\.3`/);
  });
});
