// Real-model checks for the silero, silence-timer and smart-turn pipelines, run only on request because no model is
// committed. The root vitest config runs each smoke file in its own process: onnxruntime-node aborts in a second worker
// thread of one process.
// Vitest's setup unsets the perception paths, so pass TITAN_TEST_HOST_STATE=1 as well:
//
// TITAN_TEST_HOST_STATE=1 PERCEPTION_MODEL_DIR=<dir> PERCEPTION_CORPUS_DIR=<root> pnpm vitest run vad-turn.smoke
// Smart Turn runs in its own process, whose entry exists only in the built product: run `pnpm build` first.
import { join } from "node:path";
import type { ReplayEvent } from "@titan-design/media-replay";
import { describe, expect, it } from "vitest";
import { defaultBenchDir, paramsRow } from "../../bench/rules.js";
import { readManifest } from "../../corpus/manifest.js";
import { defaultManifestPath } from "../../paths.js";
import { storeLoader } from "../load.js";
import { replayClips } from "../run.js";
import { loadPipeline, type LoadedPipeline } from "./index.js";
import { benchModelPath, benchSileroVad } from "./silero.js";
import { parseSmartTurnParams, smartTurnPipeline } from "./smart-turn.js";
import { childProcessDeps, startSmartTurnProcess } from "./smart-turn-process.js";

const modelDir = process.env.PERCEPTION_MODEL_DIR;
const corpusDir = process.env.PERCEPTION_CORPUS_DIR;
const CLIPS = 3;
const TIMEOUT_MS = 120_000;

const BUILT_CHILD = new URL("../../../dist/smart-turn-child.js", import.meta.url);

const rowParams = (pipeline: string, rowId: string) => paramsRow(join(defaultBenchDir(), "pipelines.json"), rowId, pipeline).params;

let smartTurnPid: number | undefined;

/** The smart-turn row as `loadPipeline` builds it in fast mode, but with the built product's model process entry. */
function builtSmartTurn(rowId: string): LoadedPipeline {
  const params = parseSmartTurnParams(rowParams("smart-turn", rowId));
  const vad = benchSileroVad("v6.3");
  const model = startSmartTurnProcess({ modelPath: benchModelPath("smart-turn-v3.2-cpu"), threshold: params.threshold }, childProcessDeps(BUILT_CHILD));
  smartTurnPid = model.pid;
  return { create: smartTurnPipeline({ vad, detector: () => model.detector, waitForPredictions: true }, params), dispose: model.terminate };
}

const isRunning = (pid: number | undefined): boolean => {
  try {
    return pid !== undefined && process.kill(pid, 0);
  } catch {
    return false;
  }
};

async function replayRow(pipeline: string, rowId: string): Promise<ReplayEvent[]> {
  const clips = readManifest(defaultManifestPath()).clips.filter((c) => c.set === "gen-turns").slice(0, CLIPS);
  const loaded = pipeline === "smart-turn" ? builtSmartTurn(rowId) : loadPipeline(pipeline, { params: rowParams(pipeline, rowId) });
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

  it("smart-turn notes each prediction from its own process, closes every clip's last turn and leaves no process", { timeout: TIMEOUT_MS }, async () => {
    const events = await replayRow("smart-turn", "smart-turn-200");

    const predictions = probabilities(events, "note", "probability");
    expect(predictions.length).toBeGreaterThan(0);
    expect(inUnitRange(predictions)).toBe(true);
    expect(events.filter((e) => e.kind === "endpoint").length).toBeGreaterThanOrEqual(CLIPS);
    expect(probabilities(events, "note", "handover_ms").length).toBe(predictions.length);
    expect([smartTurnPid !== undefined, isRunning(smartTurnPid)]).toEqual([true, false]);
  });
});
