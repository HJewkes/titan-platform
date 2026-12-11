import { describe, expect, it } from "vitest";
import type { ReplayEvent } from "./schemas.js";
import { vadScore } from "./score-vad.js";

const vad = (clip_t_us: number, p: number): ReplayEvent => ({ kind: "vad", clip_t_us, host_ns: String(clip_t_us), attrs: { p } });

/** One `vad` event per 20 ms frame, with `p` chosen by clip time. */
const track = (untilUs: number, p: (t_us: number) => number): ReplayEvent[] =>
  Array.from({ length: untilUs / 20_000 }, (_, i) => vad(i * 20_000, p(i * 20_000)));

const turn = (t0_us: number, t1_us: number) => ({ t0_us, t1_us, end: "complete" as const });

describe("vadScore", () => {
  it("counts two seconds above threshold outside any turn on a one hour clip as one false onset per hour", () => {
    const events = track(3_600_000_000, (t) => (t >= 4_000_000 && t < 6_000_000 ? 0.9 : 0.1));

    const score = vadScore([], events, { threshold: 0.5 });

    expect(score?.falseOnsets).toBe(1);
    expect(score?.falseOnsetsPerHour).toBe(1);
  });

  it("rates speech recall inside turns and false speech outside them, per frame", () => {
    const events = [vad(0, 0.9), vad(20_000, 0.1), vad(40_000, 0.9), vad(60_000, 0.9), vad(80_000, 0.1), vad(100_000, 0.1)];

    const score = vadScore([turn(40_000, 100_000)], events, { threshold: 0.5 });

    expect(score?.speechRecall).toBe(2 / 3);
    expect(score?.falseSpeechRate).toBe(1 / 3);
    expect(score?.falseOnsets).toBe(1);
  });

  it("does not count speech that runs past the end of a turn as a new onset", () => {
    const events = [vad(0, 0.9), vad(20_000, 0.9), vad(40_000, 0.9)];

    const score = vadScore([turn(0, 20_000)], events, { threshold: 0.5 });

    expect(score?.falseOnsets).toBe(0);
  });

  it("measures end-of-speech delay to the first frame below threshold after each turn", () => {
    const events = track(3_000_000, (t) => (t < 700_000 || (t >= 1_000_000 && t < 2_200_000) ? 0.9 : 0.1));

    const score = vadScore([turn(0, 500_000), turn(1_000_000, 2_000_000)], events, { threshold: 0.5 });

    expect(score?.endDelayMs).toEqual([200, 200]);
  });

  it("gives no delay for a turn the probability never drops after before the next one", () => {
    const events = track(2_000_000, () => 0.9);

    const score = vadScore([turn(0, 500_000), turn(1_000_000, 2_000_000)], events, { threshold: 0.5 });

    expect(score?.endDelayMs).toEqual([]);
  });

  it("leaves a ratio with no frames to divide by undefined", () => {
    const score = vadScore([], [vad(0, 0.1)], { threshold: 0.5 });

    expect(score?.speechRecall).toBeUndefined();
  });

  it("is undefined without vad events carrying a probability", () => {
    const events: ReplayEvent[] = [{ kind: "vad", clip_t_us: 0, host_ns: "0" }];

    expect(vadScore([turn(0, 500_000)], events, { threshold: 0.5 })).toBeUndefined();
  });
});
