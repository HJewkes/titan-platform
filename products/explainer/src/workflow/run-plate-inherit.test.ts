import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { RenderInput } from "../render/render-video.js";
import { ScriptSchema, type ScriptV1 } from "../script-schema.js";
import { ArtifactStore } from "./artifacts.js";
import { openState, type RunOutcome } from "./host.js";
import { runRunCli } from "./run-cli.js";
import { cloneFixture, dropSeeds, fakeHost, fakeRender, fakeScriptModel, seededRun, type Fixture } from "./run-fakes.test-helpers.js";

let fx: Fixture;
afterEach(() => fx.cleanup());
afterAll(dropSeeds);

/** Stores `script` without the beats `drop` names and returns its sha, for a `--pin script=<sha>`. */
function storeWithout(script: ScriptV1, drop: readonly string[]): string {
  const db = openState(fx.dataDir);
  try {
    const kept = { ...script, beats: script.beats.filter((beat) => !drop.includes(beat.id)) };
    return new ArtifactStore(fx.dataDir, db).putText(JSON.stringify(kept), "script", { runId: "input", stage: "input" });
  } finally {
    db.close();
  }
}

/** The ids of the timeline beats a render drew over a plate, with each plate's bytes. */
function platedBeats(render: RenderInput | undefined): [string, string][] {
  const plate = render?.plate;
  return plate && "beats" in plate ? Object.entries(plate.beats).map(([id, file]) => [id, readFileSync(file, "utf8")]) : [];
}

/** A run whose sixth beat sits over a plate, and the CLI to rerun it with. Beats 2 and 3 continue beat 1, so the script stands without them. */
async function platedRun() {
  const seed = await seededRun({ to: "render" });
  fx = cloneFixture(seed);
  const render = fakeRender();
  const host = fakeHost(fx, fakeScriptModel(), render);
  const outcomes: RunOutcome[] = [];
  const deps = { host, out: () => undefined, err: () => undefined, onOutcome: (outcome: RunOutcome) => void outcomes.push(outcome) };
  const rerun = (from: string, base: string, ...flags: string[]) => runRunCli(["run", "--from", from, "--to", "render", "--base", base, ...flags, "--data-dir", fx.dataDir], deps);
  const scriptSha = seed.result.report.rows.find((row) => row.stage === "rewrite")!.outputs.script!;
  const script = ScriptSchema.parse(JSON.parse(readFileSync(path.join(fx.dataDir, "artifacts", scriptSha), "utf8")));
  const plates = path.join(fx.dataDir, "..", "plates");
  mkdirSync(plates, { recursive: true });
  writeFileSync(path.join(plates, "sixth.mp4"), "sixth beat's plate");
  writeFileSync(path.join(plates, "map.json"), JSON.stringify({ "beat-06": "sixth.mp4" }));
  await rerun("render", seed.result.runId, "--plate-beats", path.join(plates, "map.json"));
  const last = () => outcomes.at(-1)!;
  return { script, ids: script.beats.map((beat) => beat.id), renders: render.renders, rerun, last };
}

describe("a rerun that inherits a per-beat plate", { timeout: 60_000 }, () => {
  it("keeps the plate on its script beat when an earlier beat is dropped", async () => {
    const { script, ids, renders, rerun, last } = await platedRun();

    const code = await rerun("resolve", last().runId, "--pin", `script=${storeWithout(script, [ids[1]!])}`);

    expect(code).toBe(0);
    expect(platedBeats(renders.at(-1))).toEqual([["beat-05", "sixth beat's plate"]]);
    expect(renders.at(-1)?.timeline.beats.filter((beat) => beat.plate === true).map((beat) => beat.id)).toEqual(["beat-05"]);
  });

  it("keeps the plate on its script beat through a second rerun that drops another beat", async () => {
    const { script, ids, renders, rerun, last } = await platedRun();
    await rerun("resolve", last().runId, "--pin", `script=${storeWithout(script, [ids[1]!])}`);

    const code = await rerun("resolve", last().runId, "--pin", `script=${storeWithout(script, [ids[1]!, ids[2]!])}`);

    expect(code).toBe(0);
    expect(platedBeats(renders.at(-1))).toEqual([["beat-04", "sixth beat's plate"]]);
  });

  it("fails naming the script beat when the plated beat itself is dropped", async () => {
    const { script, ids, renders, rerun, last } = await platedRun();

    const code = await rerun("resolve", last().runId, "--pin", `script=${storeWithout(script, [ids[5]!])}`);

    expect(code).toBe(1);
    expect(last().error).toContain(`plate names script beats this run does not have: ${ids[5]}`);
    expect(renders).toHaveLength(1);
  });

  it("keeps the plate on its script beat when a rerun from tts pins a script without an earlier beat", async () => {
    const { script, ids, renders, rerun, last } = await platedRun();

    const code = await rerun("tts", last().runId, "--pin", `script=${storeWithout(script, [ids[1]!])}`);

    expect(code).toBe(0);
    expect(platedBeats(renders.at(-1))).toEqual([["beat-05", "sixth beat's plate"]]);
  });

  it("reads the cached render when a rerun from render changes nothing", async () => {
    const { renders, rerun, last } = await platedRun();

    const code = await rerun("render", last().runId);

    expect(code).toBe(0);
    expect(renders).toHaveLength(1);
  });
});
