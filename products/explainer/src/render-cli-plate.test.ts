import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_HOST } from "./render/render-fixtures.test-helpers.js";
import type { RenderManifest } from "./render/render-manifest.js";
import type { RenderInput } from "./render/render-video.js";
import { runRenderCli, type RenderCliDeps } from "./render-cli.js";

const SHA = "a".repeat(64);
const MANIFEST: RenderManifest = {
  schema: "explainer.render-manifest/v1", workers: 1, fps: 30, frames: 0, durationS: 0, pageDurationS: 0, renderWallS: 0, draft: true, qaGate: "skipped",
  host: FAKE_HOST, shas: { timeline: SHA, page: SHA, mix: SHA, mp4: SHA, vtt: SHA },
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "explainer-render-cli-plate-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A synthetic 2 s board of hook beats. */
function writeBoard(): string {
  const beats = ["beat-01", "beat-02"].map((id, i) => ({ id, type: "hook", duration_s: 1, spoken: `Synthetic line ${i + 1}.`, slots: { line: `Line ${i + 1}` } }));
  const file = path.join(dir, "sample.json");
  writeFileSync(file, JSON.stringify({ video_type: "sample-type", title: "A synthetic board", beats }));
  return file;
}

/** The CLI with a stand-in page and a render that records its input and encodes nothing, so no ffmpeg or browser runs. */
function recordingDeps(renders: RenderInput[], err: string[]): RenderCliDeps {
  const pageDir = path.join(dir, "page");
  mkdirSync(pageDir, { recursive: true });
  writeFileSync(path.join(pageDir, "index.html"), "<!doctype html>");
  return {
    page: async () => ({ dir: pageDir, sha: "a".repeat(64) }),
    render: async (input) => {
      renders.push(input);
      return { mp4: "", vtt: "", manifest: "", data: MANIFEST };
    },
    gate: () => ({ sha: "e".repeat(64), gate: [], inspect: {} }),
    out: () => undefined,
    err: (text) => void err.push(text),
  };
}

const plateFlags = (renders: RenderInput[]) => renders[0]?.timeline.beats.map((beat) => beat.plate);

describe("explainer render --plate", { timeout: 60_000 }, () => {
  it("passes a whole-video plate to the render and marks every beat plated", async () => {
    // Arrange
    const renders: RenderInput[] = [];
    const plate = path.join(dir, "plate.mp4");

    // Act
    const code = await runRenderCli(["render", writeBoard(), "--no-qa", "--plate", plate, "--out", path.join(dir, "out")], recordingDeps(renders, []));

    // Assert
    expect(code).toBe(0);
    expect(renders[0]?.plate).toEqual({ video: plate });
    expect(plateFlags(renders)).toEqual([true, true]);
  });

  it("passes a per-beat map with paths resolved against the map, and marks only the beats it names", async () => {
    // Arrange
    const renders: RenderInput[] = [];
    const map = path.join(dir, "plates", "map.json");
    mkdirSync(path.dirname(map));
    writeFileSync(map, JSON.stringify({ "beat-02": "two.mp4" }));

    // Act
    const code = await runRenderCli(["render", writeBoard(), "--no-qa", "--plate-beats", map, "--out", path.join(dir, "out")], recordingDeps(renders, []));

    // Assert
    expect(code).toBe(0);
    expect(renders[0]?.plate).toEqual({ beats: { "beat-02": path.join(dir, "plates", "two.mp4") } });
    expect(plateFlags(renders)).toEqual([undefined, true]);
  });

  it("refuses --plate with --plate-beats before rendering", async () => {
    // Arrange
    const renders: RenderInput[] = [];
    const err: string[] = [];
    const map = path.join(dir, "map.json");
    writeFileSync(map, "{}");

    // Act
    const code = await runRenderCli(["render", writeBoard(), "--plate", "a.mp4", "--plate-beats", map, "--out", path.join(dir, "out")], recordingDeps(renders, err));

    // Assert
    expect(code).toBe(1);
    expect(renders).toEqual([]);
    expect(err.join("")).toContain("exclusive");
  });

  it("renders with no plate and no plated beat when neither flag is given", async () => {
    // Arrange
    const renders: RenderInput[] = [];

    // Act
    await runRenderCli(["render", writeBoard(), "--no-qa", "--out", path.join(dir, "out")], recordingDeps(renders, []));

    // Assert
    expect(renders[0]?.plate).toBeUndefined();
    expect(plateFlags(renders)).toEqual([undefined, undefined]);
  });
});
