import { describe, expect, it } from "vitest";
import { bargeInScore, type BargeTake } from "./score-barge.js";

const OPTIONS = { duckWindowUs: 1_000_000, stopWindowUs: 2_000_000, preOnsetUs: 100_000 };
const REPLY = { t0_us: 0, t1_us: 20_000_000 };
const ONSET = 10_000_000;

const interruption = (ducksUs: number[], stopsUs: number[] = []): BargeTake => ({ kind: "interruption", reply: REPLY, onsetUs: ONSET, ducksUs, stopsUs });

describe("bargeInScore", () => {
  it("scores a duck 300 ms after onset as a hit with 300 ms latency", () => {
    const score = bargeInScore([interruption([ONSET + 300_000], [ONSET + 800_000])], OPTIONS);

    expect(score.interruption.missedDuck?.count).toBe(0);
    expect(score.interruption.duckLatencyMs.p50).toBe(300);
    expect(score.interruption.stopLatencyMs.p50).toBe(800);
    expect(score.falseDucks?.count).toBe(0);
  });

  it("answers the onset with a duck 50 ms early but counts one 500 ms early as false", () => {
    const early = bargeInScore([interruption([ONSET - 50_000])], OPTIONS);
    const tooEarly = bargeInScore([interruption([ONSET - 500_000])], OPTIONS);

    expect(early.interruption.missedDuck?.count).toBe(0);
    expect(early.interruption.duckLatencyMs.p50).toBe(-50);
    expect(early.falseDucks?.count).toBe(0);
    expect(tooEarly.interruption.missedDuck?.count).toBe(1);
    expect(tooEarly.falseDucks?.count).toBe(1);
  });

  it("marks a take stopped before onset as pre-empted and leaves it out of the latencies", () => {
    const takes = [interruption([ONSET + 200_000], [ONSET + 600_000]), interruption([ONSET - 2_000_000], [ONSET - 1_500_000])];

    const score = bargeInScore(takes, OPTIONS);

    expect(score.interruption.preEmpted).toBe(1);
    expect(score.interruption.missedStop?.trials).toBe(1);
    expect(score.interruption.duckLatencyMs).toMatchObject({ n: 1, p50: 200 });
    expect(score.interruption.stopLatencyMs).toMatchObject({ n: 1, p50: 600 });
    expect(score.falseStops?.count).toBe(1);
  });

  it("bounds zero false ducks in 20 minutes of reply at about 9 per hour rather than reporting zero", () => {
    const takes = [{ kind: "reply-only" as const, reply: { t0_us: 0, t1_us: 20 * 60_000_000 }, ducksUs: [], stopsUs: [] }];

    const score = bargeInScore(takes, OPTIONS);

    expect(score.falseDucks?.count).toBe(0);
    expect(score.falseDucks?.minutes).toBe(20);
    expect((score.falseDucks?.upperPerMinute ?? 0) * 60).toBeCloseTo(9, 1);
  });

  it("gives missed counts a Wilson 95% interval", () => {
    const takes = Array.from({ length: 10 }, (_, i) => interruption(i < 2 ? [] : [ONSET + 200_000]));

    const missed = bargeInScore(takes, OPTIONS).interruption.missedDuck;

    expect(missed?.rate).toBe(0.2);
    expect(missed?.lower).toBeCloseTo(0.0567, 3);
    expect(missed?.upper).toBeCloseTo(0.5098, 3);
  });

  it("scores a stop-word take by its stop and sorts backchannels into stopped, ducked and ignored", () => {
    const stopWord: BargeTake = { kind: "stop-word", reply: REPLY, onsetUs: ONSET, ducksUs: [], stopsUs: [ONSET + 350_000] };
    const backchannel = (ducksUs: number[], stopsUs: number[]): BargeTake => ({ kind: "backchannel", reply: REPLY, onsetUs: ONSET, ducksUs, stopsUs });

    const score = bargeInScore([stopWord, backchannel([ONSET + 250_000], []), backchannel([], [ONSET + 900_000]), backchannel([], [])], OPTIONS);

    expect(score.stopWord.missedDuck?.count).toBe(0);
    expect(score.stopWord.stopLatencyMs.p50).toBe(350);
    expect(score.backchannel).toEqual({ takes: 3, stopped: 1, ducked: 1, ignored: 1 });
  });
});
