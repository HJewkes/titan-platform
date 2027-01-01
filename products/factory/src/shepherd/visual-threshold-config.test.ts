import { describe, expect, it } from "vitest";
import { VisualThresholdSchema } from "./visual-threshold-config.js";

const rule = { mode: "shadow", snapshotPaths: [], apiPaths: [], tokenPaths: [], harnessPaths: [] };
const ceiling = 20 * 1024 * 1024;

describe("the visual threshold schema", () => {
  it("accepts maxBytes at 20 MiB and refuses one byte more", () => {
    expect(VisualThresholdSchema.safeParse({ ...rule, maxBytes: ceiling }).success).toBe(true);
    expect(VisualThresholdSchema.safeParse({ ...rule, maxBytes: ceiling + 1 }).success).toBe(false);
  });
});
