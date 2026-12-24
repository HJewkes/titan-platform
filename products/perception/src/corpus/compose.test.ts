import { readFileSync } from "node:fs";
import { clipPath } from "@titan-design/media-replay";
import { decodeWav } from "@titan-design/speech-tts";
import { describe, expect, it } from "vitest";
import { buildCorpus } from "./build.js";
import { spokenText } from "./compose.js";
import { fakeFfmpeg, fakeSpeech, tempRoot, testSpec } from "./fixtures.test-helpers.js";

const sampleAt = (us: number): number => Math.round((us * 16_000) / 1_000_000);

async function buildTurnClip() {
  const root = tempRoot();
  const { manifest } = await buildCorpus(["gen-turns"], { spec: testSpec(), root, speech: fakeSpeech(), run: fakeFfmpeg, previous: [] });
  const clip = manifest.clips.find((c) => c.id === "gen-turns/u01/fake-a")!;
  const audio = decodeWav(readFileSync(clipPath(root, clip.sha256, clip.ext)));
  return { clip, samples: audio.samples };
}

describe("turn clips composed from the fake TTS", () => {
  it("labels each phrase boundary at the gap spec's sample counts, with lead-in and trailing silence", async () => {
    const { clip } = await buildTurnClip();

    const turns = clip.labels.turns!;

    expect(turns.map((t) => t.end)).toEqual(["pause", "pause", "complete"]);
    expect(turns[0]!.t0_us).toBe(300_000);
    expect(turns[1]!.t0_us - turns[0]!.t1_us).toBe(300_000);
    expect(turns[2]!.t0_us - turns[1]!.t1_us).toBe(900_000);
    expect(clip.format.durationUs - turns[2]!.t1_us).toBe(1_500_000);
  });

  it("puts speech inside every labelled turn and only silence between them", async () => {
    const { clip, samples } = await buildTurnClip();
    const turns = clip.labels.turns!;

    const gapSamples = turns.slice(1).flatMap((t, i) => [...samples.slice(sampleAt(turns[i]!.t1_us), sampleAt(t.t0_us))]);
    const turnPeaks = turns.map((t) => Math.max(...samples.slice(sampleAt(t.t0_us), sampleAt(t.t0_us) + 320).map(Math.abs)));

    expect(gapSamples.every((s) => s === 0)).toBe(true);
    expect(turnPeaks.every((peak) => peak > 0.01)).toBe(true);
  });

  it("records the transcript in written form while the voice is given each term's reading", async () => {
    const { manifest } = await buildCorpus(["gen-tech"], { spec: testSpec(), root: tempRoot(), speech: fakeSpeech(), run: fakeFfmpeg, previous: [] });

    const clip = manifest.clips.find((c) => c.id === "gen-tech/t01/fake-a")!;

    expect(clip.labels.transcript).toBe("Run pnpm in the worktree");
    expect(clip.labels.terms).toEqual(["pnpm"]);
    expect(clip.source.type === "generated" && clip.source.params.spoken).toEqual(["Run p n p m in the worktree"]);
  });
});

describe("spokenText", () => {
  it("swaps whole words only, leaving a longer word that contains the term", () => {
    const terms = testSpec().terms.terms;

    expect(spokenText("pnpm and pnpm2 and xpnpm", terms)).toBe("p n p m and pnpm2 and xpnpm");
  });
});
