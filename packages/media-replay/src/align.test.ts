import { describe, expect, it } from "vitest";
import { alignLag, clockMap } from "./align.js";

const RATE = 48_000;

/** Seeded uniform generator (mulberry32), so the noise is the same on every run. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianNoise(length: number, rms: number, seed: number): Float32Array {
  const next = seeded(seed);
  return Float32Array.from({ length }, () => rms * Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next()));
}

/** A one second linear chirp from 200 Hz to 8 kHz, evaluated `delay` samples late so a fractional shift is exact. */
function chirp(length: number, delay = 0): Float32Array {
  const [f0, f1, seconds] = [200, 8000, 1];
  return Float32Array.from({ length }, (_, n) => {
    const t = (n - delay) / RATE;
    return t < 0 || t > seconds ? 0 : Math.sin(2 * Math.PI * (f0 * t + ((f1 - f0) / (2 * seconds)) * t * t));
  });
}

describe("alignLag", () => {
  it("finds a one second chirp at a fractional offset inside five seconds of noise at 0 dB SNR", () => {
    const reference = chirp(RATE);
    const recording = gaussianNoise(5 * RATE, Math.SQRT1_2, 7);
    const placed = chirp(RATE + 2, 0.5);
    placed.forEach((v, i) => (recording[12_345 + i] = recording[12_345 + i]! + v));

    const found = alignLag(reference, recording, { maxLagSamples: 4 * RATE });

    expect(found.lag).toBeGreaterThan(12_345.4);
    expect(found.lag).toBeLessThan(12_345.6);
    expect(found.peak).toBeGreaterThan(0.5);
    expect(found.secondPeakRatio).toBeLessThan(0.5);
  });

  it("flags a reference that occurs twice at equal strength as ambiguous", () => {
    const reference = gaussianNoise(4_800, 0.3, 11);
    const recording = new Float32Array(RATE);
    reference.forEach((v, i) => {
      recording[1_000 + i] = v;
      recording[30_000 + i] = v;
    });

    const found = alignLag(reference, recording, { maxLagSamples: RATE });

    expect(found.secondPeakRatio).toBeGreaterThan(0.99);
  });

  it("ignores a recording outside the from/to window", () => {
    const reference = gaussianNoise(4_800, 0.3, 13);
    const recording = new Float32Array(RATE);
    reference.forEach((v, i) => {
      recording[1_000 + i] = 2 * v;
      recording[30_000 + i] = v;
    });

    const found = alignLag(reference, recording, { maxLagSamples: RATE, from: 20_000 });

    expect(found.lag).toBeCloseTo(30_000, 3);
    expect(found.peak).toBeCloseTo(1, 3);
  });
});

describe("clockMap", () => {
  it("recovers 50 ppm of drift from two pairs a minute apart and maps the midpoint between them", () => {
    const start = 9_000_000_000_000_000n;
    const samplesPerNs = (RATE / 1e9) * (1 + 50e-6);
    const pairs = [
      { host_ns: start, w: 1_000 },
      { host_ns: start + 60_000_000_000n, w: 1_000 + 60e9 * samplesPerNs },
    ];

    const map = clockMap(pairs, { sampleRate: RATE });

    expect(map.driftPpm).toBeCloseTo(50, 0);
    expect(map.toW(start + 30_000_000_000n)).toBeCloseTo(1_000 + 30e9 * samplesPerNs, 3);
    expect(map.residualUs).toBeCloseTo(0, 6);
  });

  it("reports the scatter of pairs that do not sit on one line", () => {
    const pairs = [0, 1, 2, 3].map((s) => ({ host_ns: BigInt(s) * 1_000_000_000n, w: s * RATE + (s % 2 === 0 ? 48 : -48) }));

    const map = clockMap(pairs, { sampleRate: RATE });

    expect(map.residualUs).toBeGreaterThan(500);
  });

  it("refuses a single pair, which cannot fix a rate", () => {
    expect(() => clockMap([{ host_ns: 0n, w: 0 }], { sampleRate: RATE })).toThrow(/two pairs/);
  });
});
