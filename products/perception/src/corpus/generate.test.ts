import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { clipPath } from "@titan-design/media-replay";
import { decodeWav, encodeWav, type KokoroG2p } from "@titan-design/speech-tts";
import { describe, expect, it } from "vitest";
import { buildCorpus } from "./build.js";
import type { CommandRunner } from "./command.js";
import { speakTrimmed } from "./compose.js";
import { fakeFfmpeg, fakeSpeech, tempRoot, testSpec } from "./fixtures.test-helpers.js";
import { kokoroSpeechStep } from "./kokoro.js";
import { saySpeechStep } from "./say.js";
import { CorpusSpecSchema, type CorpusSpec } from "./spec.js";
import { motionEvents, positionExpr } from "./video.js";

const LICENCE = { spdx: "CC0-1.0", readOn: "2026-01-01" };
const sampleAt = (us: number): number => Math.round((us * 16_000) / 1_000_000);

function specWithVoice(voice: { id: string; engine: string }, text: string): CorpusSpec {
  const base = testSpec();
  return CorpusSpecSchema.parse({
    ...base,
    scripts: { ...base.scripts, utterances: [{ id: "t01", kind: "technical", text }], turns: [] },
    voices: { voices: [{ ...voice, speed: 1, licence: LICENCE }], sets: { "gen-tech": [voice.id] } },
    noise: { ...base.noise, mix: { voice: voice.id, kind: "technical" } },
  });
}

// Reads every word but one; a word it cannot read gets no phonemes, as misaki does for an unknown word.
const g2pWithout = (unknown: string): KokoroG2p => ({
  tokens: (text) => text.split(" ").map((word) => ({ text: word, phonemes: word === unknown ? null : "ə", whitespace: " " })),
});

describe("the kokoro speech step", () => {
  it("fails the build naming a word the G2P cannot read, before any model loads", async () => {
    const step = await kokoroSpeechStep({
      g2p: g2pWithout("zorptrix"),
      loadEngine: () => Promise.reject(new Error("the engine must not load")),
      runtime: { device: "cpu", cacheDir: tempRoot() },
    });
    const spec = specWithVoice({ id: "af_heart", engine: "kokoro" }, "restart the zorptrix now");

    const build = buildCorpus(["gen-tech"], { spec, root: tempRoot(), speech: new Map([["kokoro", step]]), run: fakeFfmpeg, previous: [] });

    await expect(build).rejects.toThrow(/zorptrix/);
  });
});

const sayRunner = (calls: { command: string; args: readonly string[] }[]): CommandRunner => async (command, args) => {
  calls.push({ command, args });
  if (command === "sw_vers") return { stdout: "15.1\n" };
  const tone = Float32Array.from({ length: 8000 }, (_, i) => 0.2 * Math.sin(i / 5));
  await writeFile(args[args.indexOf("-o") + 1]!, encodeWav({ samples: tone, sampleRate: 16_000 }));
  return { stdout: "" };
};

describe("the say speech step", () => {
  it("reports its clips as skipped off macOS without running say", async () => {
    const calls: { command: string; args: readonly string[] }[] = [];
    const speech = new Map([["say", saySpeechStep({ run: sayRunner(calls), platform: "linux" })]]);
    const spec = specWithVoice({ id: "Samantha", engine: "say" }, "hand me the clamp");

    const { outcomes, manifest } = await buildCorpus(["gen-tech"], { spec, root: tempRoot(), speech, run: fakeFfmpeg, previous: [] });

    expect(outcomes).toEqual([{ id: "gen-tech/t01/Samantha", status: "skipped", detail: "not macOS" }]);
    expect(manifest.clips).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("on macOS asks say for 16 kHz int16 WAV, speaks phoneme overrides as the bare word and records the OS version", async () => {
    const calls: { command: string; args: readonly string[] }[] = [];
    const speech = new Map([["say", saySpeechStep({ run: sayRunner(calls), platform: "darwin" })]]);
    const spec = specWithVoice({ id: "Samantha", engine: "say" }, "score it with wave to [vec](/vˈɛk/) two");

    const { manifest } = await buildCorpus(["gen-tech"], { spec, root: tempRoot(), speech, run: fakeFfmpeg, previous: [] });

    const sayArgs = calls.find((c) => c.command === "say")!.args;
    expect(sayArgs).toContain("--data-format=LEI16@16000");
    expect(sayArgs.at(-1)).toBe("score it with wave to vec two");
    const source = manifest.clips[0]!.source;
    expect(source.type === "generated" && source.tools.say).toBe("macOS 15.1");
  });
});

describe("the noise and quiet sets", () => {
  it("mixes each chosen speech clip under each bed, recording the SNR, the bed and both input hashes", async () => {
    const { manifest } = await buildCorpus(["gen-noise"], { spec: testSpec(), root: tempRoot(), speech: fakeSpeech(), run: fakeFfmpeg, previous: [] });

    const bed = manifest.clips.find((c) => c.id === "gen-noise/bed-pink")!;
    const mix = manifest.clips.find((c) => c.id === "gen-noise/t01/fake-a/pink/snr5")!;

    expect(mix.labels).toMatchObject({ snrDb: 5, noise: { class: "pink", clipId: bed.id }, transcript: "Run pnpm in the worktree" });
    expect(mix.source.type === "generated" && mix.source.inputs[1]).toBe(bed.sha256);
  });

  it("labels quiet clips as not addressed and with no turns", async () => {
    const { manifest } = await buildCorpus(["gen-quiet"], { spec: testSpec(), root: tempRoot(), speech: fakeSpeech(), run: fakeFfmpeg, previous: [] });

    expect(manifest.clips.map((c) => [c.id, c.labels, c.format.durationUs])).toEqual([["gen-quiet/silence", { addressed: false, turns: [] }, 1_000_000]]);
  });
});

describe("the generated video set", () => {
  const clip = testSpec().video.clips[0]!;

  it("holds the box before the window, moves it inside it, and holds it at the target after", () => {
    const x = positionExpr(clip, 0);

    expect(x).toBe("if(lt(t,1.000),0,if(lt(t,1.500),0+(40)*(t-1.000)/(1.500-1.000),40))");
  });

  it("labels motion_start and settle at each move's window edges", async () => {
    const { manifest } = await buildCorpus(["gen-video"], { spec: testSpec(), root: tempRoot(), speech: fakeSpeech(), run: fakeFfmpeg, previous: [] });

    expect(motionEvents(clip).map((e) => [e.kind, e.t_us])).toEqual([["motion_start", 1_000_000], ["settle", 1_500_000]]);
    expect(manifest.clips[0]).toMatchObject({ id: "gen-video/v1", kind: "video", ext: "mp4", format: { width: 64, height: 36, fps: 10, durationUs: 3_000_000 } });
    expect(manifest.clips[0]!.labels.events).toHaveLength(2);
  });
});

describe("the keyword set", () => {
  const build = async () => {
    const root = tempRoot();
    const { manifest } = await buildCorpus(["gen-keyword"], { spec: testSpec(), root, speech: fakeSpeech(), run: fakeFfmpeg, previous: [] });
    return { root, clips: manifest.clips };
  };

  it("places the keyword event on the phrase's samples exactly, from sample counts", async () => {
    const { root, clips } = await build();
    const clip = clips.find((c) => c.id === "gen-keyword/k01/hey-bolt/fake-a")!;
    const voice = testSpec().voices.voices[0]!;
    const phrase = await speakTrimmed(fakeSpeech().get("fake")!, "Hey Bolt", voice);
    const samples = decodeWav(readFileSync(clipPath(root, clip.sha256, clip.ext))).samples;

    const [event] = clip.labels.events!;
    const [t0, t1] = [sampleAt(event!.t_us), sampleAt(Number(event!.attrs!.t1_us))];

    expect(event).toMatchObject({ kind: "keyword", t_us: 300_000, attrs: { phrase: "hey bolt" } });
    expect(t1 - t0).toBe(phrase.length);
    expect(samples.slice(t0, t1)).toEqual(decodeWav(encodeWav({ samples: phrase, sampleRate: 16_000 })).samples);
    expect(samples.slice(t1, t1 + sampleAt(150_000)).every((x) => x === 0)).toBe(true);
  });

  it("voices each carrier once per phrase and bare, both addressed, and near misses unaddressed with no event", async () => {
    const { clips } = await build();
    const clean = clips.filter((c) => c.source.type === "generated" && c.source.recipe === "speech");

    expect(clean.map((c) => [c.id, c.labels.addressed, c.labels.events!.length, c.labels.transcript])).toEqual([
      ["gen-keyword/k01/hey-bolt/fake-a", true, 1, "Hey Bolt, tighten the clamp"],
      ["gen-keyword/k01/none/fake-a", true, 0, "Tighten the clamp"],
      ["gen-keyword/n01/fake-a", false, 0, "The bolts are loose"],
    ]);
    expect(clips.find((c) => c.id === "gen-keyword/k01/hey-bolt/fake-a/pink/snr5")!.labels).toMatchObject({ snrDb: 5, events: clean[0]!.labels.events });
  });
});
