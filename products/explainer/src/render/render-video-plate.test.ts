import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeRenderDeps } from "./render-fakes.test-helpers.js";
import { timelineOf } from "./render-fixtures.test-helpers.js";
import { renderVideo, type RenderDeps, type RenderInput } from "./render-video.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "explainer-render-plate-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

interface Seen {
  transparent?: boolean;
  encoderArgs: unknown[];
}

/** The fake render's deps, recording what capture and the encoder were asked for. */
function spiedDeps(seen: Seen): RenderDeps {
  const fake = fakeRenderDeps();
  return {
    ...fake,
    captureFrames: (options, sink) => {
      seen.transparent = options.transparent;
      return fake.captureFrames(options, sink);
    },
    startEncoder: (...args) => {
      seen.encoderArgs = args;
      return fake.startEncoder(...args);
    },
  };
}

const input = (overrides: Partial<RenderInput> = {}): RenderInput => ({
  timeline: timelineOf([1, 1]), pageUrl: "http://127.0.0.1:1/", pageSha: "a".repeat(64), workers: 1, outDir: path.join(dir, "out"), stem: "sample", ...overrides,
});

describe("renderVideo with a plate", { timeout: 60_000 }, () => {
  it("captures opaque frames and encodes them with no plate input when no plate is given", async () => {
    const seen: Seen = { encoderArgs: [] };

    const result = await renderVideo(input(), spiedDeps(seen));

    expect(seen.transparent).toBeUndefined();
    expect(seen.encoderArgs).toHaveLength(3);
    expect(result.data.shas.plate).toBeUndefined();
    expect(existsSync(path.join(dir, "out", "plate.mp4"))).toBe(false);
  });

  it("captures with alpha, encodes over the plate track and records its sha", async () => {
    const plate = path.join(dir, "testsrc.mp4");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=30:duration=1", plate]);
    const seen: Seen = { encoderArgs: [] };

    const result = await renderVideo(input({ plate: { beats: { "beat-2": plate } } }), spiedDeps(seen));

    const track = path.join(dir, "out", "plate.mp4");
    expect(seen.transparent).toBe(true);
    expect(seen.encoderArgs[3]).toBe(track);
    expect(result.data.shas.plate).toMatch(/^[0-9a-f]{64}$/);
  });
});
