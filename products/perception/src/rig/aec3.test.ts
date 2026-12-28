import { describe, expect, it } from "vitest";
import { aec3, type Aec3Engine } from "./aec3.js";

interface Call {
  op: "analyze" | "process";
  length: number;
  first: number;
}

function fakeEngine(): { calls: Call[]; factory: () => Promise<Aec3Engine> } {
  const calls: Call[] = [];
  const engine: Aec3Engine = {
    analyze: ([data]) => calls.push({ op: "analyze", length: data!.length, first: data![0]! }),
    processSize: ([data]) => data!.length,
    process: ([out], [data]) => {
      calls.push({ op: "process", length: data!.length, first: data![0]! });
      out!.set(data!.map((v) => v / 2));
    },
    free: () => undefined,
  };
  return { calls, factory: () => Promise.resolve(engine) };
}

const ms = (count: number, from = 0): Float32Array => Float32Array.from({ length: count * 48 }, (_, i) => from + i);

describe("aec3 adapter", () => {
  it("analyses two 10 ms render periods before processing two capture periods and carries the last 5 ms", async () => {
    const { calls, factory } = fakeEngine();
    const canceller = await aec3({ factory });

    canceller.render(ms(25));
    const cleaned = canceller.capture(ms(25, 10_000));

    expect(calls.map((c) => c.op)).toEqual(["analyze", "analyze", "process", "process"]);
    expect(calls.every((c) => c.length === 480)).toBe(true);
    expect(cleaned).toHaveLength(960);
    expect(cleaned[0]).toBe(5_000);
    canceller.render(ms(5, 1_200));
    canceller.capture(ms(5, 11_200));
    expect(calls.slice(4).map((c) => [c.op, c.first])).toEqual([["analyze", 960], ["process", 10_960]]);
  });

  it("holds render past the queue limit and analyses it only as capture catches up", async () => {
    const { calls, factory } = fakeEngine();
    const canceller = await aec3({ factory, maxRenderAhead: 2 });

    canceller.render(ms(50));
    expect(calls.map((c) => c.op)).toEqual(["analyze", "analyze"]);
    canceller.capture(ms(10));

    expect(calls.map((c) => c.op)).toEqual(["analyze", "analyze", "process", "analyze"]);
    expect(canceller.stats()).toEqual({ maxQueueDepth: 5, underflows: 0 });
  });

  it("counts a capture period with no render analysed for it as an underflow", async () => {
    const { factory } = fakeEngine();
    const canceller = await aec3({ factory });

    canceller.capture(ms(10));
    canceller.render(ms(20));
    canceller.capture(ms(10));

    expect(canceller.stats().underflows).toBe(1);
  });

  it("reports analyse plus process time per period", async () => {
    const { factory } = fakeEngine();
    let clock = 0;
    const canceller = await aec3({ factory, now: () => (clock += 0.5) });

    canceller.render(ms(10));
    canceller.capture(ms(10));

    expect(canceller.msPerFrame()).toMatchObject({ n: 1, p50: 1 });
  });
});
