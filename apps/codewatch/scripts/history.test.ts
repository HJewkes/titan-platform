// Mutation caught: starting the tail loop at `tags.length - tail + 1` drops one of the newest tags.
import { describe, expect, it } from "vitest";
import { subsample, type TagRef } from "./history.js";

const tags = (count: number): TagRef[] =>
  Array.from({ length: count }, (_, i) => ({ ref: `v${i}`, commit: `c${i}`, date: "2026-01-01" }));

const picked = (count: number, step: number, tail: number): string[] => subsample(tags(count), step, tail).map((t) => t.ref);

describe("subsample", () => {
  it("keeps every step-th tag plus the newest tail, oldest first", () => {
    expect(picked(12, 4, 3)).toEqual(["v0", "v4", "v8", "v9", "v10", "v11"]);
  });

  it("lists a tag once when a step lands inside the tail", () => {
    expect(picked(10, 4, 2)).toEqual(["v0", "v4", "v8", "v9"]);
  });

  it("keeps every tag when the tail is longer than the history", () => {
    expect(picked(3, 4, 10)).toEqual(["v0", "v1", "v2"]);
  });

  it("returns nothing for a repository without tags", () => {
    expect(picked(0, 4, 3)).toEqual([]);
  });
});
