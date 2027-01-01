import { describe, expect, it } from "vitest";
import { cosine, enrol } from "./cosine.js";

describe("cosine", () => {
  it("is 1 for parallel vectors of any length, 0 for orthogonal and -1 for opposite", () => {
    expect(cosine([2, 0, 0], [5, 0, 0])).toBeCloseTo(1, 12);
    expect(cosine([1, 0], [0, 3])).toBeCloseTo(0, 12);
    expect(cosine([1, 1], [-2, -2])).toBeCloseTo(-1, 12);
  });

  it("is 0 rather than NaN against an all-zero vector", () => {
    expect(cosine([0, 0], [1, 2])).toBe(0);
  });

  it("refuses embeddings of different lengths", () => {
    expect(() => cosine([1, 2], [1, 2, 3])).toThrow(/differ in length: 2 and 3/);
  });

  it.each([NaN, Infinity, -Infinity])("refuses a %s component in either embedding", (bad) => {
    expect(() => cosine([bad, 1], [1, 2])).toThrow(/non-finite/);
    expect(() => cosine([1, 2], [1, bad])).toThrow(/non-finite/);
  });

  it.each([NaN, Infinity])("refuses a %s component even against an all-zero embedding", (bad) => {
    expect(() => cosine([0, 0], [bad, 1])).toThrow(/non-finite/);
    expect(() => cosine([bad, 1], [0, 0])).toThrow(/non-finite/);
  });
});

describe("enrol", () => {
  it("weights each utterance equally whatever its raw norm: two orthogonal embeddings score 0.707 against each", () => {
    const loud = new Float32Array([3, 0]);
    const quiet = new Float32Array([0, 1]);

    const enrolment = enrol([loud, quiet]);

    expect(cosine(enrolment, loud)).toBeCloseTo(Math.SQRT1_2, 6);
    expect(cosine(enrolment, quiet)).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it("returns the normalised embedding itself for a single utterance", () => {
    expect([...enrol([[0, 4, 3]])]).toEqual([0, expect.closeTo(0.8, 6), expect.closeTo(0.6, 6)]);
  });

  it("refuses no embeddings, mixed lengths and an all-zero embedding", () => {
    expect(() => enrol([])).toThrow(/at least one/);
    expect(() => enrol([[1, 0], [1, 0, 0]])).toThrow(/differ in length/);
    expect(() => enrol([[1, 0], [0, 0]])).toThrow(/all-zero/);
  });

  it.each([NaN, Infinity, -Infinity])("refuses a %s component in any embedding", (bad) => {
    expect(() => enrol([[bad, 1], [1, 0]])).toThrow(/non-finite/);
    expect(() => enrol([[1, 0], [1, bad]])).toThrow(/non-finite/);
  });
});
