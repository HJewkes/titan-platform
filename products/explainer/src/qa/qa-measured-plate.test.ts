import type { Moment, ProbedMoment } from "@titan-design/render-qa";
import { describe, expect, it } from "vitest";
import { measuredFindings } from "./qa-measured.js";

const STAGE = { width: 1920, height: 1080 };
const FPS = 30;

/** One 5 s beat whose page draws nothing: its picture is the plate composited behind the transparent stage. */
const timeline = { beats: [{ id: "plated", startS: 0, durationS: 5, cues: [] }] };
const times = [0, 1, 2, 3, 4, 4.5];
const moments: Moment[] = times.map((t, i) => ({ beat: "plated", local: t, t, kind: i === times.length - 1 ? "end" : "mid", why: "sample" }));
const probed: ProbedMoment[] = times.map((t) => ({ beat: "plated", t, texts: [], boxes: [] }));
const diffs = Array.from({ length: 5 * FPS }, () => 0.02);

const codes = (plated?: ReadonlySet<string>): string[] =>
  measuredFindings({ timeline, moments, probed, diffs, fps: FPS, stage: STAGE, ...(plated ? { plated } : {}) }).map((finding) => finding.code);

describe("measured fill checks on a plated beat", () => {
  it("reads an empty page with no plate as unfilled and empty", () => {
    // Arrange: no plate behind the beat.

    // Act
    const found = codes();

    // Assert
    expect(found).toEqual(expect.arrayContaining(["content-fill", "stage-empty"]));
  });

  it("skips content-fill and stage-empty for a beat a supplied plate fills", () => {
    // Arrange
    const plated = new Set(["plated"]);

    // Act
    const found = codes(plated);

    // Assert
    expect(found).not.toContain("content-fill");
    expect(found).not.toContain("stage-empty");
  });
});
