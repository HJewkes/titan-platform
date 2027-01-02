import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { ArtifactStore } from "./artifacts.js";
import { BridgeFileSchema } from "./bridge.js";
import { openState, runOneStage, runVideo } from "./host.js";
import { cloneFixture, dropSeeds, fakeFfmpeg, fakeRender, fakeHost, fakeMedia, fakeScriptModel, fixture, seededRun, type Fixture } from "./run-fakes.test-helpers.js";
import { ffmpegMedia, runSheetsStage } from "./sheets-stage.js";
import { soloScript } from "../template-fill/fill-fixtures.test-helpers.js";

let fx: Fixture | undefined;
afterEach(() => fx?.cleanup());
afterAll(dropSeeds);

const row = (outcome: Awaited<ReturnType<typeof runVideo>>, stage: string) => outcome.report.rows.find((r) => r.stage === stage)!;
const artifact = (sha: string): string => readFileSync(path.join(fx!.dataDir, "artifacts", sha), "utf8");
const SidecarShape = z.object({ posterAtS: z.number(), poster: z.string(), take: z.string(), explainer: z.object({ videoId: z.string(), runIds: z.array(z.string()), scriptSha: z.string() }) });
const sidecarOf = (sha: string) => SidecarShape.parse(JSON.parse(artifact(sha)));
const FingerprintShape = z.object({ schema: z.string(), beats: z.array(z.object({ id: z.string(), layoutKey: z.string(), pixel: z.null() })) });

/** The fixture's bridge with the theater also taking the sidecar and the poster, as a host bridge does. */
function linkSidecarIntoTheater(fixture: Fixture): void {
  const file = path.join(fixture.dataDir, "bridge.json");
  const bridge = BridgeFileSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  const files = { ...bridge.theater.files, sidecar: ".video.json", poster: "-poster.jpg" };
  writeFileSync(file, JSON.stringify({ ...bridge, theater: { ...bridge.theater, files } }));
}

async function firstRun(fixture: Fixture) {
  const media = fakeMedia();
  const result = await runVideo({ spine: fixture.spine, facts: fixture.facts }, fakeHost(fixture, fakeScriptModel(), fakeRender(), { media }));
  return { result, media };
}

/** A copy of the file's default run, as `fx`, and that run's outcome. */
async function copiedRun() {
  const seed = await seededRun();
  fx = cloneFixture(seed);
  return seed.result;
}

describe("the sheets stage in a run", () => {
  it("writes the sidecar, the poster and the fingerprint, and export links the first two into the theater", async () => {
    fx = fixture();
    linkSidecarIntoTheater(fx);

    const { result, media } = await firstRun(fx);

    expect(result.status, result.error).toBe("completed");
    const { sidecar, poster, fingerprint } = row(result, "sheets").outputs;
    expect(Object.keys(row(result, "sheets").outputs).sort()).toEqual(["contact-sheets", "fingerprint", "poster", "sidecar"]);
    expect(media.frames).toEqual([60]);
    expect(sidecarOf(sidecar!)).toMatchObject({ posterAtS: 60, poster: "demo-poster.jpg", explainer: { videoId: result.runId, runIds: [result.runId], scriptSha: row(result, "rewrite").outputs.script } });
    expect(FingerprintShape.parse(JSON.parse(artifact(fingerprint!))).beats.length).toBeGreaterThan(0);
    expect(readFileSync(path.join(fx.theater, "demo.video.json"), "utf8")).toBe(artifact(sidecar!));
    expect(readFileSync(path.join(fx.theater, "demo-poster.jpg"), "utf8")).toBe(artifact(poster!));
  });

  it("lists both runs of a video in a repair run's sidecar, oldest first", async () => {
    const first = await copiedRun();

    const repair = await runVideo({ from: "sheets", base: first.runId }, fakeHost(fx!, fakeScriptModel(), fakeRender()));

    expect(repair.status, repair.error).toBe("completed");
    expect(sidecarOf(row(repair, "sheets").outputs.sidecar!).explainer).toMatchObject({ videoId: first.runId, runIds: [first.runId, repair.runId] });
  });

  it("writes take v3 for the third run of a video", async () => {
    const first = await copiedRun();
    const host = fakeHost(fx!, fakeScriptModel(), fakeRender());

    const second = await runVideo({ from: "sheets", base: first.runId }, host);
    const third = await runVideo({ from: "sheets", base: first.runId }, host);

    expect(sidecarOf(row(first, "sheets").outputs.sidecar!).take).toBe("v1");
    expect(sidecarOf(row(second, "sheets").outputs.sidecar!).take).toBe("v2");
    expect(sidecarOf(row(third, "sheets").outputs.sidecar!).take).toBe("v3");
  });
});

describe("explainer stage sheets", () => {
  it("lists the runs of the video it names, hits the cache on the same runs and misses it once the video has a new run", async () => {
    const first = await copiedRun();
    const host = fakeHost(fx!, fakeScriptModel(), fakeRender());
    const inputs = { mp4: row(first, "render").outputs.mp4!, script: row(first, "rewrite").outputs.script! };

    const once = await runOneStage({ stage: "sheets", inputs, video: first.runId }, host);
    const again = await runOneStage({ stage: "sheets", inputs, video: first.runId }, host);
    const repair = await runVideo({ from: "sheets", base: first.runId }, host);
    const after = await runOneStage({ stage: "sheets", inputs, video: first.runId }, host);

    expect(sidecarOf(once.outputs.sidecar!).explainer.runIds).toEqual([first.runId]);
    expect(again.cached).toBe(true);
    expect(after.cached).toBeFalsy();
    expect(sidecarOf(after.outputs.sidecar!).explainer.runIds).toEqual([first.runId, repair.runId]);
  });

  it("makes the child run the video's only run when no video is named", async () => {
    const first = await copiedRun();
    const inputs = { mp4: row(first, "render").outputs.mp4!, script: row(first, "rewrite").outputs.script! };

    const record = await runOneStage({ stage: "sheets", inputs }, fakeHost(fx!, fakeScriptModel(), fakeRender()));

    expect(sidecarOf(record.outputs.sidecar!).explainer).toMatchObject({ videoId: record.childRunId, runIds: [record.childRunId] });
  });

  it("refuses a video no run belongs to", async () => {
    const first = await copiedRun();
    const inputs = { mp4: row(first, "render").outputs.mp4!, script: row(first, "rewrite").outputs.script! };

    const run = runOneStage({ stage: "sheets", inputs, video: "no-such-video" }, fakeHost(fx!, fakeScriptModel(), fakeRender()));

    await expect(run).rejects.toThrow("no explainer-video run belongs to video no-such-video");
  });
});

const CONTACT_TIMELINE = {
  durationS: 10,
  beats: [
    { id: "intro", kind: "title", startS: 0, durationS: 4, slots: {}, chapter: { n: 1, of: 2, label: "Opening" } },
    { id: "body", kind: "list", startS: 4, durationS: 6, slots: {}, reveals: [{ target: "row-1", atS: 1 }], chapter: { n: 2, of: 2, label: "The Body" } },
  ],
};
const BODY_MARKS = [{ t: 5.5, beat: "body", kind: "settled" }];
const TreeShape = z.object({ entries: z.array(z.object({ path: z.string(), sha: z.string() })) });
const CellsShape = z.object({ cells: z.array(z.object({ beat: z.string(), rule: z.string() })) });

/** The stage on its own with a fake ffmpeg, the render's timeline and, when asked, the render's page marks. */
async function contactSheetsRun(withMarks: boolean) {
  const root = mkdtempSync(path.join(tmpdir(), "explainer-sheets-test-"));
  try {
    const from = { runId: "sheets-test", stage: "sheets" };
    const store = new ArtifactStore(root, openState(root));
    const video = path.join(root, "video.mp4");
    writeFileSync(video, "video");
    const put = (value: unknown, kind: string) => store.putText(JSON.stringify(value), kind, from);
    const artifacts: Record<string, string> = {
      mp4: store.putFile(video, "mp4", from), script: put(soloScript({ beat: "list", labels: ["tick Two lanes"] }), "script"),
      timeline: put(CONTACT_TIMELINE, "timeline"), ...(withMarks ? { marks: put(BODY_MARKS, "marks") } : {}),
    };
    const outcome = await runSheetsStage({ artifacts, store, from, remainingUsd: 0 }, { status: "review", stem: "demo" }, fakeMedia(10), fakeFfmpeg);
    const tree = TreeShape.parse(JSON.parse(store.readText(outcome.outputs["contact-sheets"]!)));
    const cells = CellsShape.parse(JSON.parse(store.readText(tree.entries.find((entry) => entry.path === "cells.json")!.sha))).cells;
    return { paths: tree.entries.map((entry) => entry.path), cells };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("the sheets stage's contact sheets", () => {
  it("cuts a beat the render's marks cover by those marks", async () => {
    const { cells } = await contactSheetsRun(true);

    expect(cells.filter((cell) => cell.beat === "body").map((cell) => cell.rule)).toEqual(["marks"]);
    expect(cells.filter((cell) => cell.beat === "intro").map((cell) => cell.rule)).toEqual(["hero"]);
  });

  it("cuts every beat by the section 2.2 rules when the render published no marks", async () => {
    const { cells } = await contactSheetsRun(false);

    expect(cells.map((cell) => [cell.beat, cell.rule])).toEqual([["intro", "hero"], ["body", "build"]]);
  });

  it("stores one sheet per chapter in the tree", async () => {
    const { paths } = await contactSheetsRun(false);

    expect(paths.filter((entry) => /^sheet-.*\.png$/.test(entry)).sort()).toEqual(["sheet-opening.png", "sheet-the-body.png"]);
  });
});

const hasFfmpeg =spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

describe.skipIf(!hasFfmpeg)("the sheets stage on a real video", () => {
  it("probes an ffmpeg-made video and grabs a 480 px poster 30 % in", async () => {
    const first = await copiedRun();
    const mp4File = path.join(path.join(fx!.dataDir, ".."), "synthetic.mp4");
    const made = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=duration=4:size=320x180:rate=10", "-pix_fmt", "yuv420p", mp4File]);
    expect(made.status, made.stderr.toString()).toBe(0);
    const db = openState(fx!.dataDir);
    const mp4 = new ArtifactStore(fx!.dataDir, db).putFile(mp4File, "mp4", { runId: "input", stage: "input" });
    db.close();

    const record = await runOneStage({ stage: "sheets", inputs: { mp4, script: row(first, "rewrite").outputs.script! } }, fakeHost(fx!, fakeScriptModel(), fakeRender(), { media: ffmpegMedia() }));

    expect(sidecarOf(record.outputs.sidecar!).posterAtS).toBe(1.2);
    const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name,width", "-of", "csv=p=0", path.join(fx!.dataDir, "artifacts", record.outputs.poster!)]);
    expect(probe.stdout.toString().trim()).toBe("mjpeg,480");
  });
});
