import { describe, expect, it } from "vitest";
import { JudgeConfigSchema } from "../eval-harness.js";
import { renderManifestJson, type RenderManifest } from "../render/render-manifest.js";
import { BridgeFileSchema } from "../workflow/bridge.js";
import { stageSpec, type RunSettings } from "../workflow/stage-spec.js";
import { FROM, qaStageHarness } from "./qa-stage.test-helpers.js";

const harness = qaStageHarness();
const SHA = "a".repeat(64);

/** One 4 s beat with a cue still to come past its settled end, so a lone lead line reads as late-fill. */
const timeline = (plate: boolean) => ({
  durationS: 4,
  beats: [{ id: "b1-verdict", kind: "verdict", startS: 0, durationS: 4, slots: {}, cues: { reasons: 3.9 }, ...(plate ? { plate: true } : {}) }],
});

/** A page that draws nothing but counts one content run: all three fill checks fire unless the beat is skipped. */
const BARE_PAGE = { contentRuns: 1, probeAt: () => ({ texts: [], boxes: [] }) };

function manifest(plateSha: string | undefined): string {
  const data: RenderManifest = {
    schema: "explainer.render-manifest/v1", workers: 1, fps: 30, frames: 120, durationS: 4, pageDurationS: 4, renderWallS: 1, draft: false, qaGate: "absent",
    host: { platform: "test", arch: "test", cpuModel: "test", cpus: 1, node: "test", ffmpeg: "test", chromium: "test" },
    shas: { timeline: SHA, page: SHA, mix: SHA, mp4: SHA, vtt: SHA, ...(plateSha ? { plate: plateSha } : {}) },
  };
  return renderManifestJson(data);
}

const rendered = (plateSha: string | undefined) => () => ({ "render-manifest": harness.store().putText(manifest(plateSha), "render-manifest", FROM) });

/** Which of the three plate-blind checks the stage reported. */
async function fillFindings(plateMarked: boolean, extra?: () => Record<string, string>): Promise<string[]> {
  const { report } = await harness.run(BARE_PAGE, { timeline: timeline(plateMarked), ...(extra ? { extra } : {}) });
  const found = new Set([...report.errors.map((error) => error.kind as string), ...report.measured.map((finding) => finding.code)]);
  return ["late-fill", "content-fill", "stage-empty"].filter((code) => found.has(code));
}

const ALL = ["late-fill", "content-fill", "stage-empty"];

describe("qa stage on a plated render", () => {
  it("skips late-fill, content-fill and stage-empty on a beat marked plate when the render used a plate", async () => {
    const found = await fillFindings(true, rendered(SHA));

    expect(found).toEqual([]);
  });

  it("judges a beat marked plate when the render used no plate", async () => {
    const found = await fillFindings(true, rendered(undefined));

    expect(found).toEqual(ALL);
  });

  it("judges a beat marked plate when no render manifest reaches the stage", async () => {
    const found = await fillFindings(true);

    expect(found).toEqual(ALL);
  });

  it("judges an unmarked beat of a render that used a plate", async () => {
    const found = await fillFindings(false, rendered(SHA));

    expect(found).toEqual(ALL);
  });
});

describe("qa stage spec with a render manifest", () => {
  const settings: RunSettings = { scriptModel: "sonnet", judge: JudgeConfigSchema.parse({ provider: "claude-print", model: "sonnet" }), rounds: 1 };
  const bridge = () => BridgeFileSchema.parse({ schema: "explainer-bridge/v1", theater: { dir: "/theater", stem: "demo", files: {} } });
  const artifacts = { mp4: SHA, timeline: SHA, words: SHA, script: SHA, resolved: SHA, page: SHA };
  const spec = (extra: Record<string, string>) => stageSpec({ stage: "qa", artifacts: { ...artifacts, ...extra }, settings, sample: 0, remainingUsd: 1, bridge });

  it("hands the manifest to the stage and keys on it", () => {
    const without = spec({});

    const withManifest = spec({ "render-manifest": "b".repeat(64) });

    expect(withManifest.inputs["render-manifest"]).toBe("b".repeat(64));
    expect(withManifest.key).not.toBe(without.key);
  });
});
