// Real-model checks for the silero, silence-timer and smart-turn pipelines, run only on request because no model is
// committed. The root vitest config runs each smoke file in its own process: onnxruntime-node aborts in a second worker
// thread of one process.
// Vitest's setup unsets the perception paths, so pass TITAN_TEST_HOST_STATE=1 as well:
//
// TITAN_TEST_HOST_STATE=1 PERCEPTION_MODEL_DIR=<dir> PERCEPTION_CORPUS_DIR=<root> pnpm vitest run vad-turn.smoke
import { join } from "node:path";
import type { ReplayEvent } from "@titan-design/media-replay";
import { describe, expect, it } from "vitest";
import { defaultBenchDir, paramsRow } from "../../bench/rules.js";
import { readManifest } from "../../corpus/manifest.js";
import { defaultManifestPath } from "../../paths.js";
import { storeLoader } from "../load.js";
import { replayClips } from "../run.js";
import { loadPipeline } from "./index.js";

const modelDir = process.env.PERCEPTION_MODEL_DIR;
const corpusDir = process.env.PERCEPTION_CORPUS_DIR;
const CLIPS = 3;
const TIMEOUT_MS = 120_000;

async function replayRow(pipeline: string, rowId: string): Promise<ReplayEvent[]> {
  const row = paramsRow(join(defaultBenchDir(), "pipelines.json"), rowId, pipeline);
  const clips = readManifest(defaultManifestPath()).clips.filter((c) => c.set === "gen-turns").slice(0, CLIPS);
  const loaded = loadPipeline(pipeline, { params: row.params });
  try {
    return await replayClips({ clips, load: storeLoader(corpusDir ?? ""), pipeline: loaded, realtime: false });
  } finally {
    await loaded.dispose();
  }
}

/** The clip markers are notes too, so only events carrying `key` count. */
const probabilities = (events: readonly ReplayEvent[], kind: ReplayEvent["kind"], key: string): unknown[] =>
  events.flatMap((e) => (e.kind === kind && e.attrs && key in e.attrs ? [e.attrs[key]] : []));

const inUnitRange = (values: readonly unknown[]): boolean => values.every((p) => typeof p === "number" && p >= 0 && p <= 1);

describe.skipIf(modelDir === undefined || corpusDir === undefined)("VAD and end-of-turn pipelines on gen-turns", () => {
  it.each([
    ["silero", "silero-v4-default"],
    ["silero", "silero-v6.3-default"],
    ["silence-timer", "silence-700"],
  ])("%s %s logs probabilities and closes every clip's turns", { timeout: TIMEOUT_MS }, async (pipeline, row) => {
    const events = await replayRow(pipeline, row);

    const ps = probabilities(events, "vad", "p");
    expect(ps.length).toBeGreaterThan(0);
    expect(inUnitRange(ps)).toBe(true);
    expect(events.filter((e) => e.kind === "endpoint").length).toBeGreaterThanOrEqual(CLIPS);
  });

  it("smart-turn notes each prediction and closes every clip's last turn", { timeout: TIMEOUT_MS }, async () => {
    const events = await replayRow("smart-turn", "smart-turn-200");

    const predictions = probabilities(events, "note", "probability");
    expect(predictions.length).toBeGreaterThan(0);
    expect(inUnitRange(predictions)).toBe(true);
    expect(events.filter((e) => e.kind === "endpoint").length).toBeGreaterThanOrEqual(CLIPS);
  });
});
