import { describe, expect, it } from "vitest";
import { addPair, band, NO_NOISE, pooledSigma, sigmaOf, type NoiseSettings } from "./noise.js";

const SETTINGS: NoiseSettings = { bandSigmas: 2, lockAfterPairs: 5, minPairs: 3, defaultBand: 1.5 };

describe("noise", () => {
  it("pools σ within pairs, so pairs from very different code versions do not inflate it", () => {
    const pairs = [{ a: 10, b: 10.4 }, { a: 0, b: -0.4 }, { a: -20, b: -20 }];

    expect(pooledSigma(pairs)).toBeCloseTo(Math.sqrt((0.16 + 0.16) / 6), 10);
  });

  it("locks σ at the fifth pair and ignores every pair after it", () => {
    let state = NO_NOISE;
    for (const a of [0, 5, 10, 15]) state = addPair(state, { a, b: a + 0.2 }, SETTINGS);
    expect(state.locked).toBeUndefined();

    state = addPair(state, { a: 20, b: 20.2 }, SETTINGS);
    const locked = sigmaOf(state);
    state = addPair(state, { a: 0, b: 9 }, SETTINGS);

    expect(locked).toBeCloseTo(Math.sqrt(0.04 / 2), 10);
    expect(sigmaOf(state)).toBe(locked);
    expect(state.pairs).toHaveLength(5);
  });

  it("keeps the default band until σ is trusted, then uses 2σ once it locks", () => {
    const narrow = [0, 1].reduce((state, a) => addPair(state, { a, b: a + 0.1 }, SETTINGS), NO_NOISE);
    const wide = [0, 1, 2].reduce((state, a) => addPair(state, { a, b: a + 2 }, SETTINGS), NO_NOISE);
    const locked = [0, 1, 2, 3, 4].reduce((state, a) => addPair(state, { a, b: a + 0.2 }, SETTINGS), NO_NOISE);

    expect(band(narrow, SETTINGS)).toBe(1.5);
    expect(band(wide, SETTINGS)).toBeCloseTo(2 * Math.sqrt(2), 10);
    expect(band(locked, SETTINGS)).toBeCloseTo(2 * Math.sqrt(0.02), 10);
  });

  it("never lets the band drop below the minimum effect, before or after σ locks at 0", () => {
    const settings = { ...SETTINGS, defaultBand: 0.1, minEffect: 0.5 };
    const repeats = (count: number) => Array.from({ length: count }, () => ({ a: 7, b: 7 })).reduce((state, pair) => addPair(state, pair, settings), NO_NOISE);

    expect(repeats(5).locked).toBe(0);
    expect([0, 3, 5].map((count) => band(repeats(count), settings))).toEqual([0.5, 0.5, 0.5]);
  });

  it("leaves a band wider than the minimum effect alone", () => {
    const settings = { ...SETTINGS, minEffect: 0.5 };
    const wide = [0, 1, 2, 3, 4].reduce((state, a) => addPair(state, { a, b: a + 2 }, settings), NO_NOISE);

    expect(band(NO_NOISE, settings)).toBe(1.5);
    expect(band(wide, settings)).toBeCloseTo(2 * Math.sqrt(2), 10);
  });

  it("still narrows to 0 when σ locks at 0 and no minimum effect is set", () => {
    const locked = [0, 1, 2, 3, 4].reduce((state, a) => addPair(state, { a, b: a }, SETTINGS), NO_NOISE);

    expect(band(locked, SETTINGS)).toBe(0);
  });
});
