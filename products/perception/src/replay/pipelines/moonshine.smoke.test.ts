import type { ReplayEvent } from "@titan-design/media-replay";
import { describe, expect, it } from "vitest";
import { readManifest } from "../../corpus/manifest.js";
import { corpusRoot, defaultManifestPath } from "../../paths.js";
import { storeLoader } from "../load.js";
import { replayClips } from "../run.js";
import { inThreadClient, moonshineFiles, moonshinePipeline } from "./moonshine.js";
import { loadTranscriber } from "./moonshine-serve.js";
import { sttContext } from "./stt-common.js";

// Runs only on request, against the files `bench models fetch` put in place for moonshine-small-streaming-en:
// PERCEPTION_MODEL_DIR=<model dir> PERCEPTION_CORPUS_DIR=<corpus root> TITAN_TEST_HOST_STATE=1 \
//   pnpm vitest run --project native-smoke products/perception/src/replay/pipelines/moonshine.smoke
// It decodes on the test's own thread: the worker entry exists only in the built product.
const ready = Boolean(process.env.PERCEPTION_MODEL_DIR && process.env.PERCEPTION_CORPUS_DIR);
const CLIP = "gen-tech/p01/af_heart";

describe.skipIf(!ready)("moonshine on the real small streaming model", () => {
  it("streams partials and closes one final holding the clip's sentence", async () => {
    const transcriber = await loadTranscriber({ files: moonshineFiles({ model: "moonshine-small-streaming-en" }, sttContext(process.env)), arch: 4 });
    const clip = readManifest(defaultManifestPath()).clips.find((c) => c.id === CLIP) ?? expect.unreachable(`no clip ${CLIP}`);
    const pipeline = { create: moonshinePipeline(inThreadClient(() => transcriber.createStream({ updateInterval: 0.5 }))), dispose: () => Promise.resolve() };
    let events: readonly ReplayEvent[] = [];
    try {
      await replayClips({ clips: [clip], load: storeLoader(corpusRoot()), pipeline, realtime: false, onClip: (_clip, logged) => (events = logged) });
    } finally {
      transcriber.close();
    }

    const finals = events.filter((e) => e.kind === "final").map((e) => String(e.attrs?.text).toLowerCase());
    expect(events.filter((e) => e.kind === "partial").length).toBeGreaterThan(1);
    expect(finals.join(" ")).toContain("small flat screwdriver");
  }, 120_000);
});
