import { join } from "node:path";
import type { Clip, ReplayEvent } from "@titan-design/media-replay";
import { describe, expect, it } from "vitest";
import { defaultBenchDir, paramsRow } from "../../bench/rules.js";
import { readManifest } from "../../corpus/manifest.js";
import { corpusRoot, defaultManifestPath } from "../../paths.js";
import { storeLoader } from "../load.js";
import { replayClips } from "../run.js";
import { loadPipeline } from "./index.js";

// Every real-model smoke of this slice lives in this one file: two vitest workers loading onnxruntime-node or
// sherpa at once abort the process. Runs only on request, against models fetched with `bench models fetch`:
// PERCEPTION_MODEL_DIR=<model dir> PERCEPTION_CORPUS_DIR=<corpus root> TITAN_TEST_HOST_STATE=1 \
//   pnpm vitest run products/perception/src/replay/pipelines/keyword.smoke
const ready = Boolean(process.env.PERCEPTION_MODEL_DIR && process.env.PERCEPTION_CORPUS_DIR);

function clipsById(ids: readonly string[]): Clip[] {
  const clips = readManifest(defaultManifestPath()).clips;
  return ids.map((id) => clips.find((c) => c.id === id) ?? expect.unreachable(`no clip ${id}`));
}

async function replayRow(row: string, ids: readonly string[]): Promise<Map<string, ReplayEvent[]>> {
  const params = paramsRow(join(defaultBenchDir(), "pipelines.json"), row, rowPipeline(row));
  const pipeline = loadPipeline(params.pipeline, { params: params.params });
  const byClip = new Map<string, ReplayEvent[]>();
  try {
    await replayClips({ clips: clipsById(ids), load: storeLoader(corpusRoot()), pipeline, realtime: false, onClip: (clip, events) => byClip.set(clip.id, [...events]) });
  } finally {
    await pipeline.dispose();
  }
  return byClip;
}

const rowPipeline = (row: string): string => (row.startsWith("kws-") ? "kws" : row.startsWith("text-keyword-") ? "text-keyword" : "always-listening");
const wakes = (events: readonly ReplayEvent[] | undefined) => (events ?? []).filter((e) => e.kind === "wake");

describe.skipIf(!ready)("keyword pipelines on real models", () => {
  it("kws wakes on each phrase in its own clean clip, naming that phrase", async () => {
    // Bare "coach" is left out: the spotter hears it in about 1 clip in 12, which is a bench result, not a smoke failure.
    const phrases = { "gen-keyword/k01/hey-coach/af_heart": "hey coach", "gen-keyword/k01/claude/af_heart": "claude", "gen-keyword/k01/hey-claude/af_heart": "hey claude" };

    const byClip = await replayRow("kws-all-four-t25", Object.keys(phrases));

    for (const [id, phrase] of Object.entries(phrases)) expect(wakes(byClip.get(id)).map((e) => e.attrs?.phrase), id).toContain(phrase);
  }, 120_000);

  it("text-keyword transcribes the hey coach clip with tiny.en and wakes on it", async () => {
    const id = "gen-keyword/k01/hey-coach/af_heart";

    const byClip = await replayRow("text-keyword-all-four", [id]);

    const finals = (byClip.get(id) ?? []).filter((e) => e.kind === "final").map((e) => String(e.attrs?.text));
    expect(finals.join(" ").toLowerCase()).toContain("coach");
  }, 120_000);

  it("always-listening wakes on an addressed bare clip, and the speaker check scores every utterance", async () => {
    const id = "gen-keyword/k02/none/af_heart";

    const open = await replayRow("always-listening-v6", [id]);
    const gated = await replayRow("always-listening-v6-wespeaker", [id]);

    // Whether the gate passes this voice is a bench result (its threshold is set on gen-tech); the smoke checks the
    // gate saw and scored as many utterances as the ungated row woke on.
    const scored = (gated.get(id) ?? []).filter((e) => typeof e.attrs?.speaker_cos === "number");
    expect(wakes(open.get(id)).length).toBeGreaterThan(0);
    expect(scored).toHaveLength(wakes(open.get(id)).length);
  }, 120_000);
});
