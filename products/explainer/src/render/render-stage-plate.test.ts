import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { QaGate } from "../qa/gate-profile.js";
import { fakeQa } from "../qa/qa-fakes.test-helpers.js";
import { ArtifactStore } from "../workflow/artifacts.js";
import { openState, runVideo } from "../workflow/host.js";
import { fakeHost, fakeRender, fakeScriptModel, fixture, type Fixture } from "../workflow/run-fakes.test-helpers.js";
import type { RenderPlate } from "./plate-track.js";
import { runRenderStage, type RenderEngine } from "./render-stage.js";
import type { RenderInput } from "./render-video.js";

const GATE: QaGate = { sha: "e".repeat(64), gate: [], inspect: {} };
const STOP = "stop after the render input is recorded";

let base: Fixture;
let voiced: Record<string, string>;

/** One fake run to tts; its outputs are the render stage's inputs. */
beforeAll(async () => {
  base = fixture();
  const first = await runVideo({ spine: base.spine, facts: base.facts, to: "tts" }, fakeHost(base, fakeScriptModel(), fakeRender()));
  const out = (stage: string) => first.report.rows.find((row) => row.stage === stage)!.outputs;
  voiced = { script: out("rewrite").script!, resolved: out("resolve").resolved!, words: out("tts").words!, audio: out("tts").audio! };
});
afterAll(() => base.cleanup());

/** An engine with a stand-in page whose render records its input and stops, so no browser or ffmpeg runs. */
function recordingEngine(seen: RenderInput[]): RenderEngine {
  const pageDir = path.join(base.dataDir, "stand-in-page");
  mkdirSync(pageDir, { recursive: true });
  writeFileSync(path.join(pageDir, "index.html"), "<!doctype html><head></head>");
  return {
    page: async () => ({ dir: pageDir, sha: "a".repeat(64) }),
    render: async (input) => {
      seen.push(input);
      throw new Error(STOP);
    },
  };
}

async function stageInput(plate?: RenderPlate): Promise<RenderInput> {
  const seen: RenderInput[] = [];
  const db = openState(base.dataDir);
  try {
    const input = { artifacts: voiced, store: new ArtifactStore(base.dataDir, db), from: { runId: "plate", stage: "render" }, remainingUsd: 0 };
    const config = { workers: 1, twoRun: false, noQa: true, gate: GATE, ...(plate ? { plate } : {}) };
    await expect(runRenderStage(input, config, recordingEngine(seen), fakeQa())).rejects.toThrow(STOP);
  } finally {
    db.close();
  }
  return seen[0]!;
}

describe("the render stage's plate", { timeout: 60_000 }, () => {
  it("passes RenderConfig's plate to the render and marks every beat it covers plated", async () => {
    // Arrange
    const plate = { video: path.join(base.dataDir, "plate.mp4") };

    // Act
    const rendered = await stageInput(plate);

    // Assert
    expect(rendered.plate).toEqual(plate);
    expect(rendered.timeline.beats.length).toBeGreaterThan(0);
    expect(rendered.timeline.beats.every((beat) => beat.plate === true)).toBe(true);
  });

  it("renders with no plate and no plated beat when RenderConfig has none", async () => {
    // Arrange: no plate in the config.

    // Act
    const rendered = await stageInput();

    // Assert
    expect(rendered.plate).toBeUndefined();
    expect(rendered.timeline.beats.some((beat) => beat.plate === true)).toBe(false);
  });
});
