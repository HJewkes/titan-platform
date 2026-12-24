import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writePlateTrack } from "./plate-track.js";
import { probeStreams, timelineOf } from "./render-fixtures.test-helpers.js";

const SHAPE = { fps: 30, width: 64, height: 36 };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "explainer-plate-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A synthetic moving plate: ffmpeg's test pattern, whose counter and sweep change every frame. */
function testPlate(name: string, durationS: number): string {
  const out = path.join(dir, name);
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=160x90:rate=30:duration=${durationS}`, out]);
  return out;
}

/** The mean of frame `n`'s RGB bytes. */
function frameMean(file: string, n: number): number {
  const rgb = execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", file, "-vf", `select=eq(n\\,${n})`, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  return rgb.reduce((sum, byte) => sum + byte, 0) / rgb.length;
}

const frameCount = (file: string) => Number(probeStreams(file)[0]?.nb_read_frames);

describe("writePlateTrack", { timeout: 60_000 }, () => {
  it("cuts a whole-video plate to the render's frame count, holding its last frame past its end", async () => {
    const out = path.join(dir, "track.mp4");

    await writePlateTrack({ video: testPlate("short.mp4", 0.5) }, timelineOf([0.7, 0.6]).beats, SHAPE, out);

    expect(probeStreams(out)[0]).toMatchObject({ width: 64, height: 36, nb_read_frames: "39" });
    expect(frameMean(out, 38)).toBeCloseTo(frameMean(out, 20), 0);
  });

  it("lays per-beat plates end to end on each beat's frames, with black under a beat that has none", async () => {
    const out = path.join(dir, "track.mp4");
    const beats = timelineOf([0.5, 0.5, 0.5]).beats;

    await writePlateTrack({ beats: { "beat-1": testPlate("a.mp4", 1), "beat-3": testPlate("c.mp4", 1) } }, beats, SHAPE, out);

    expect(frameCount(out)).toBe(45);
    expect(frameMean(out, 10)).toBeGreaterThan(40);
    expect(frameMean(out, 22)).toBeLessThan(2);
    expect(frameMean(out, 40)).toBeGreaterThan(40);
  });

  it("refuses a per-beat plate for a beat the timeline does not have", async () => {
    const write = writePlateTrack({ beats: { "beat-9": testPlate("a.mp4", 1) } }, timelineOf([1]).beats, SHAPE, path.join(dir, "track.mp4"));

    await expect(write).rejects.toThrow("plate names beats the timeline does not have: beat-9");
  });
});
