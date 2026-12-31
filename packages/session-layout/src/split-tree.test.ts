import { describe, expect, it } from "vitest";
import { approximateSplits } from "./split-tree.js";

const LANDSCAPE = { width: 1200, height: 800 };
const pane = (id: string, columns: number, rows: number) => ({ id, columns, rows });
const leaves = (...ids: string[]) => ids.map((id) => ({ pane: id }));

describe("approximateSplits", () => {
  it("puts two equal panes side by side when that fits the window's shape", () => {
    expect(approximateSplits([pane("a", 60, 40), pane("b", 60, 40)], LANDSCAPE)).toEqual({ split: "vertical", children: leaves("a", "b") });
  });

  it("stacks two equal panes when that fits the window's shape", () => {
    expect(approximateSplits([pane("a", 120, 19), pane("b", 120, 19)], LANDSCAPE)).toEqual({ split: "horizontal", children: leaves("a", "b") });
  });

  it("nests a stack beside a full-height pane", () => {
    expect(approximateSplits([pane("a", 60, 40), pane("b", 60, 19), pane("c", 60, 19)], LANDSCAPE)).toEqual({
      split: "vertical",
      children: [{ pane: "a" }, { split: "horizontal", children: leaves("b", "c") }],
    });
  });

  it("keeps three equal columns as one split", () => {
    expect(approximateSplits([pane("a", 40, 40), pane("b", 40, 40), pane("c", 40, 40)], LANDSCAPE)).toEqual({
      split: "vertical",
      children: leaves("a", "b", "c"),
    });
  });

  it("falls back to one flat split when no nesting fits the sizes", () => {
    expect(approximateSplits([pane("a", 100, 10), pane("b", 30, 50)], LANDSCAPE)).toEqual({ split: "vertical", children: leaves("a", "b") });
  });

  it("answers nothing for a tab with no panes", () => {
    expect(approximateSplits([], LANDSCAPE)).toBeUndefined();
  });
});
