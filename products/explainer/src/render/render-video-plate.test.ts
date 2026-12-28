import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { QaGate } from "../qa/gate-profile.js";
import { QaRefused, type EncodedQa } from "./qa-gate.js";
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
    const seen: Seen = { encoderArgs: [] };

    const result = await renderVideo(input({ plate: { beats: { "beat-2": path.join(dir, "plate.mp4") } } }), spiedDeps(seen));

    const track = path.join(dir, "out", "plate.mp4");
    expect(seen.transparent).toBe(true);
    expect(seen.encoderArgs[3]).toBe(track);
    expect(result.data.shas.plate).toMatch(/^[0-9a-f]{64}$/);
  });
});

/** A 4 s plate beat whose page holds one text run until a cue at 3.9 s: late-fill on the page alone. */
const platedTimeline = { durationS: 4, beats: [{ id: "beat-1", startS: 0, durationS: 4, cues: { call: 3.9 }, plate: true as const }] };
const lateGate: QaGate = { sha: "e".repeat(64), gate: ["late-fill"], inspect: {} };
const plateFile = (): string => path.join(dir, "plate.mp4");

describe("renderVideo fill gates over a plate", { timeout: 60_000 }, () => {
  it("refuses a plate beat as late-fill when no plate is supplied", async () => {
    // Arrange
    const unplated = input({ timeline: platedTimeline, qa: { mode: "gate", gate: lateGate } });

    // Act
    const render = renderVideo(unplated, fakeRenderDeps({ qa: { contentRuns: 1 } }));

    // Assert
    await expect(render).rejects.toBeInstanceOf(QaRefused);
  });

  it("passes the pre-capture gate on a plate beat its supplied plate covers", async () => {
    // Arrange
    const plated = input({ timeline: platedTimeline, qa: { mode: "gate", gate: lateGate }, plate: { beats: { "beat-1": plateFile() } } });

    // Act
    const result = await renderVideo(plated, fakeRenderDeps({ qa: { contentRuns: 1 } }));

    // Assert
    expect(result.data.qaGate).toBe("passed");
  });

  it("hands qa's encoded check the plated beats", async () => {
    // Arrange
    let seen: ReadonlySet<string> | undefined;
    const encoded: EncodedQa = async (_url, _files, plated) => {
      seen = plated;
      throw new Error("stop after the handoff");
    };
    const plated = input({ timeline: platedTimeline, qa: { mode: "gate", gate: lateGate, encoded }, plate: { video: plateFile() } });

    // Act
    await renderVideo(plated, fakeRenderDeps({ qa: { contentRuns: 1 } })).catch(() => undefined);

    // Assert
    expect([...(seen ?? [])]).toEqual(["beat-1"]);
  });
});
