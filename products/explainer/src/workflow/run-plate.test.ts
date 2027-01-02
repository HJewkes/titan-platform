import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { RenderPlate } from "../render/plate-track.js";
import { RenderManifestSchema } from "../render/render-manifest.js";
import { sha256 } from "./artifacts.js";
import type { RunOutcome } from "./host.js";
import { runRunCli } from "./run-cli.js";
import { cloneFixture, dropSeeds, fakeHost, fakeRender, fakeScriptModel, seededRun, type Fixture } from "./run-fakes.test-helpers.js";

/** The fake render writes these bytes as its plate track. */
const FAKE_TRACK_SHA = sha256("plate");

let fx: Fixture;
afterEach(() => fx.cleanup());
afterAll(dropSeeds);

/** A copy of an unplated run to render, and `explainer run --from render` on it with more flags. */
async function renderedRun() {
  const seed = await seededRun({ to: "render" });
  fx = cloneFixture(seed);
  const render = fakeRender();
  const host = fakeHost(fx, fakeScriptModel(), render);
  const outcomes: RunOutcome[] = [];
  const rerender = (base: string, ...flags: string[]) =>
    runRunCli(["run", "--from", "render", "--to", "render", "--base", base, ...flags, "--data-dir", fx.dataDir], { host, out: () => undefined, err: () => undefined, onOutcome: (outcome) => outcomes.push(outcome) });
  return { base: seed.result.runId, beats: seed.render.renders[0]!.timeline.beats.map((beat) => beat.id), renders: render.renders, outcomes, rerender };
}

/** A stand-in plate video beside the fixture's data dir. */
function plateFile(name: string, bytes: string): string {
  const file = path.join(fx.dataDir, "..", "plates", name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  return file;
}

/** The plate track's sha in the run's stored render manifest. */
function plateSha(outcome: RunOutcome | undefined): string | undefined {
  const sha = outcome?.report.rows.find((row) => row.stage === "render")?.outputs["render-manifest"];
  return sha === undefined ? undefined : RenderManifestSchema.parse(JSON.parse(readFileSync(path.join(fx.dataDir, "artifacts", sha), "utf8"))).shas.plate;
}

const videoBytes = (plate: RenderPlate | undefined): string | undefined => (plate && "video" in plate ? readFileSync(plate.video, "utf8") : undefined);

describe("explainer run with a plate", { timeout: 60_000 }, () => {
  it("renders the whole video over --plate and records the plate track's sha", async () => {
    const { base, renders, outcomes, rerender } = await renderedRun();

    const code = await rerender(base, "--plate", plateFile("whole.mp4", "whole plate"));

    expect(code).toBe(0);
    expect(plateSha(outcomes[0])).toBe(FAKE_TRACK_SHA);
    expect(videoBytes(renders[0]?.plate)).toBe("whole plate");
    expect(renders[0]?.timeline.beats.every((beat) => beat.plate === true)).toBe(true);
  });

  it("renders only the beats --plate-beats names over their plates and records the plate track's sha", async () => {
    const { base, beats, renders, outcomes, rerender } = await renderedRun();
    plateFile("one.mp4", "one beat's plate");
    const map = plateFile("map.json", JSON.stringify({ [beats[1]!]: "one.mp4" }));

    const code = await rerender(base, "--plate-beats", map);

    expect(code).toBe(0);
    expect(plateSha(outcomes[0])).toBe(FAKE_TRACK_SHA);
    const plate = renders[0]?.plate;
    const files = plate && "beats" in plate ? Object.entries(plate.beats).map(([id, file]) => [id, readFileSync(file, "utf8")]) : [];
    expect(files).toEqual([[beats[1], "one beat's plate"]]);
    expect(renders[0]?.timeline.beats.filter((beat) => beat.plate === true).map((beat) => beat.id)).toEqual([beats[1]]);
  });

  it("keys the render on the plate's bytes, not its path", async () => {
    const { base, renders, rerender } = await renderedRun();

    const codes = [
      await rerender(base, "--plate", plateFile("first.mp4", "same bytes")),
      await rerender(base, "--plate", plateFile("moved.mp4", "same bytes")),
      await rerender(base, "--plate", plateFile("first.mp4", "new bytes")),
    ];

    expect(codes).toEqual([0, 0, 0]);
    expect(renders.map((render) => videoBytes(render.plate))).toEqual(["same bytes", "new bytes"]);
  });

  it("keeps the base run's plate when a rerun names none", async () => {
    const { base, renders, outcomes, rerender } = await renderedRun();
    await rerender(base, "--plate", plateFile("whole.mp4", "whole plate"));

    const code = await rerender(outcomes[0]?.runId ?? base, "--sample", "render=1");

    expect(code).toBe(0);
    expect(videoBytes(renders[1]?.plate)).toBe("whole plate");
  });
});
