import { fakeTts, type TtsProvider } from "@titan-design/speech-tts";
import { describe, expect, it } from "vitest";
import { buildCorpus } from "./build.js";
import { fakeFfmpeg, fakeSpeech, tempRoot, testSpec } from "./fixtures.test-helpers.js";
import { CorpusSpecSchema } from "./spec.js";

const SETS = ["gen-tech", "gen-turns", "gen-noise", "gen-quiet", "gen-video"];

/** The fake engine a little quieter: same recipe and parameters, different bytes, as an engine upgrade would give. */
function quieterTts(): TtsProvider {
  const inner = fakeTts();
  return {
    ...inner,
    async synthesize(input, voice, options) {
      const out = await inner.synthesize(input, voice, options);
      return { ...out, audio: { ...out.audio, samples: out.audio.samples.map((s) => s * 0.9) } };
    },
  };
}

const build = (previous: Parameters<typeof buildCorpus>[1]["previous"], options: { tts?: TtsProvider; update?: boolean; sets?: string[]; spec?: ReturnType<typeof testSpec> } = {}) =>
  buildCorpus(options.sets ?? SETS, {
    spec: options.spec ?? testSpec(),
    root: tempRoot(),
    speech: fakeSpeech(options.tts),
    run: fakeFfmpeg,
    previous,
    update: options.update ?? false,
  });

describe("rebuilding the corpus", () => {
  it("gives an identical manifest when built twice with the same engine, and reports every clip reproduced", async () => {
    const first = await build([]);

    const second = await build(first.manifest.clips);

    expect(JSON.stringify(second.manifest)).toBe(JSON.stringify(first.manifest));
    expect(new Set(second.outcomes.map((o) => o.status))).toEqual(new Set(["reproduced"]));
  });

  it("reports changed engine output as drifted and keeps the manifest's row", async () => {
    const first = await build([], { sets: ["gen-tech"] });

    const rebuilt = await build(first.manifest.clips, { sets: ["gen-tech"], tts: quieterTts() });

    expect(rebuilt.outcomes.map((o) => [o.id, o.status])).toEqual([
      ["gen-tech/p01/fake-a", "drifted"],
      ["gen-tech/t01/fake-a", "drifted"],
    ]);
    expect(rebuilt.manifest).toEqual(first.manifest);
  });

  it("adopts the drifted bytes when asked to update", async () => {
    const first = await build([], { sets: ["gen-tech"] });

    const rebuilt = await build(first.manifest.clips, { sets: ["gen-tech"], tts: quieterTts(), update: true });

    expect(rebuilt.manifest.clips.map((c) => c.sha256)).not.toEqual(first.manifest.clips.map((c) => c.sha256));
  });

  it("reports a script edit as changed rather than drifted", async () => {
    const first = await build([], { sets: ["gen-tech"] });
    const spec = testSpec();
    const edited = CorpusSpecSchema.parse({ ...spec, scripts: { ...spec.scripts, utterances: [{ ...spec.scripts.utterances[0]!, text: "Hand me the long clamp" }, spec.scripts.utterances[1]!] } });

    const rebuilt = await build(first.manifest.clips, { sets: ["gen-tech"], spec: edited });

    expect(rebuilt.outcomes.find((o) => o.id === "gen-tech/p01/fake-a")?.status).toBe("changed");
    expect(rebuilt.outcomes.find((o) => o.id === "gen-tech/t01/fake-a")?.status).toBe("reproduced");
  });

  it("passes rows of sets it did not build through and drops clips the spec no longer has", async () => {
    const first = await build([], { sets: ["gen-tech", "gen-quiet"] });
    const spec = testSpec();
    const shorter = CorpusSpecSchema.parse({ ...spec, scripts: { ...spec.scripts, utterances: [spec.scripts.utterances[1]!] } });

    const rebuilt = await build(first.manifest.clips, { sets: ["gen-tech"], spec: shorter });

    expect(rebuilt.manifest.clips.map((c) => c.id)).toEqual(["gen-quiet/silence", "gen-tech/t01/fake-a"]);
    expect(rebuilt.outcomes).toContainEqual({ id: "gen-tech/p01/fake-a", status: "removed" });
  });
});
