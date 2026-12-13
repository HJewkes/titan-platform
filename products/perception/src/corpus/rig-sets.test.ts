import { readFileSync } from "node:fs";
import { clipPath } from "@titan-design/media-replay";
import { decodeWav } from "@titan-design/speech-tts";
import { describe, expect, it } from "vitest";
import { buildCorpus, resolveSets } from "./build.js";
import { fakeFfmpeg, fakeSpeech, tempRoot, testSpec } from "./fixtures.test-helpers.js";
import { checkSpec, CorpusSpecSchema } from "./spec.js";

const LEAD_US = 300_000;
// The fake TTS speaks each word as a 300 ms tone.
const WORD_US = 300_000;

async function buildRig(sets: string[]) {
  const root = tempRoot();
  const { manifest } = await buildCorpus(sets, { spec: testSpec(), root, speech: fakeSpeech(), run: fakeFfmpeg, previous: [] });
  return { root, clips: manifest.clips };
}

describe("the rig corpus sets", () => {
  it("stores owner clips at the set's own rate, labelled with their kind and the speech onset and end", async () => {
    const { root, clips } = await buildRig(["owner-sim"]);

    expect(clips.map((c) => c.id)).toEqual(["owner-sim/backchannel/b01/fake-b", "owner-sim/interruption/i01/fake-b", "owner-sim/stop/s01/fake-b"]);
    const stop = clips.find((c) => c.id === "owner-sim/stop/s01/fake-b")!;
    expect(stop.format).toMatchObject({ sampleRate: 24_000, channels: 1 });
    expect(decodeWav(readFileSync(clipPath(root, stop.sha256, stop.ext))).sampleRate).toBe(24_000);
    const [event] = stop.labels.events!;
    expect(event).toMatchObject({ kind: "stop", t_us: LEAD_US });
    expect(event!.attrs!.t1_us).toBeCloseTo(LEAD_US + WORD_US, -4);
    expect(clips.map((c) => c.labels.events![0]!.kind)).toEqual(["backchannel", "interruption", "stop"]);
  });

  it("voices each reply in the reply voice with its term readings and no owner event", async () => {
    const { clips } = await buildRig(["rig-replies"]);

    expect(clips).toHaveLength(1);
    const [reply] = clips;
    expect(reply).toMatchObject({ id: "rig-replies/r01/fake-a", format: { sampleRate: 24_000 }, labels: { speaker: "fake-a", terms: ["worktree"] } });
    expect(reply!.labels.events).toBeUndefined();
    expect(reply!.source).toMatchObject({ params: { spoken: ["I ran the suite in the work tree and two tests fail"], sampleRate: 24_000 } });
  });

  it("builds the rig sets only by name, never as part of core", () => {
    expect(resolveSets(["core"])).not.toContain("rig-replies");
    expect(resolveSets(["rig-replies", "owner-sim"])).toEqual(["rig-replies", "owner-sim"]);
  });

  it("refuses a reply that says a stop or backchannel word, whose echo would read as the owner", () => {
    const base = testSpec();
    const rig = { ...base.scripts.rig, replies: [{ id: "r02", text: "Okay, the build is green." }] };

    expect(() => checkSpec(CorpusSpecSchema.parse({ ...base, scripts: { ...base.scripts, rig } }))).toThrow('rig reply r02 says the owner word "okay"');
  });
});
