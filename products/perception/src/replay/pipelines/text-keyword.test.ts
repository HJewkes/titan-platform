import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Vad } from "@titan-design/speech-vad";
import { describe, expect, it } from "vitest";
import { defaultBenchDir, paramsRow } from "../../bench/rules.js";
import { memoryLoader, RATE, syntheticClip, toneTurns } from "../fixtures.test-helpers.js";
import { replayClips } from "../run.js";
import { loadTextKeyword, matchWakePhrase, textKeyword } from "./text-keyword.js";
import type { RunProgram } from "./whisper-cli.js";

const PHRASES = ["hey coach", "hey claude", "coach", "claude"];

const vad: Vad = { process: (f) => Promise.resolve(f.some((s) => Math.abs(s) > 3000) ? 0.9 : 0.05), reset: () => undefined };

describe("baseline text match", () => {
  it("matches a phrase as whole words, in list order", () => {
    expect(matchWakePhrase(" Hey coach, run the tests.", PHRASES)).toBe("hey coach");
    expect(matchWakePhrase("Claude, what did the log say?", PHRASES)).toBe("claude");
  });

  it("does not match a phrase inside a longer word", () => {
    expect(matchWakePhrase("Soccer coaching starts at four.", PHRASES)).toBeUndefined();
  });

  it("keeps the baseline behaviour of missing a phrase split by inner punctuation", () => {
    expect(matchWakePhrase("Hey, coach.", ["hey coach"])).toBeUndefined();
  });

  it("ignores bracketed whisper markup", () => {
    expect(matchWakePhrase("[BLANK_AUDIO] (music)", PHRASES)).toBeUndefined();
  });
});

describe("text-keyword pipeline", () => {
  it("transcribes each utterance once, logs it as final and wakes on a match", async () => {
    const turns = [
      { t0_us: 300_000, t1_us: 1_300_000, end: "complete" as const },
      { t0_us: 2_200_000, t1_us: 3_200_000, end: "complete" as const },
    ];
    const clip = syntheticClip({ id: "gen-keyword/k01/hey-coach", set: "gen-keyword", durationUs: 4_000_000, labels: { turns } });
    const said = ["Hey coach, set a timer.", "The kettle is boiling."];
    const heard: number[] = [];
    const transcribe = (samples: Float32Array) => {
      heard.push(samples.length);
      return Promise.resolve(said[heard.length - 1]!);
    };

    const events = await replayClips({
      clips: [clip],
      load: memoryLoader(new Map([[clip.id, { audio: { samples: toneTurns(turns, 4_000_000), sampleRate: RATE } }]])),
      pipeline: { create: textKeyword(() => Promise.resolve(vad), {}, transcribe, PHRASES), dispose: () => Promise.resolve() },
      realtime: false,
    });

    expect(heard).toHaveLength(2);
    expect(events.filter((e) => e.kind === "final").map((e) => e.attrs?.text)).toEqual(said);
    expect(events.filter((e) => e.kind === "wake").map((e) => e.attrs?.phrase)).toEqual(["hey coach"]);
  });
});

describe("text-keyword rows", () => {
  it("run the pinned whisper.cpp build's whisper-cli on each utterance and leave no scratch or pid behind", async () => {
    const turns = [{ t0_us: 300_000, t1_us: 1_300_000, end: "complete" as const }];
    const clip = syntheticClip({ id: "gen-keyword/k01/hey-coach", set: "gen-keyword", durationUs: 2_500_000, labels: { turns } });
    const calls: { exe: string; args: readonly string[]; live: number }[] = [];
    const run: RunProgram = (exe, args, live) => {
      live.add(4242);
      calls.push({ exe, args, live: live.size });
      live.delete(4242);
      return Promise.resolve(" Hey coach,\n set a timer.\n");
    };
    const row = paramsRow(join(defaultBenchDir(), "pipelines.json"), "text-keyword-hey-coach", "text-keyword");
    const loaded = loadTextKeyword(row.params, "/models", { vad: () => () => Promise.resolve(vad), run });

    const events = await replayClips({
      clips: [clip],
      load: memoryLoader(new Map([[clip.id, { audio: { samples: toneTurns(turns, 2_500_000), sampleRate: RATE } }]])),
      pipeline: loaded,
      realtime: false,
    });

    expect(calls.map((c) => c.exe)).toEqual([join("/models", "whisper.cpp-v1.9.6/build-cpu/bin", "whisper-cli")]);
    expect(calls[0]?.args.slice(0, 2)).toEqual(["-m", join("/models", "ggml-tiny.en.bin")]);
    expect(existsSync(dirname(calls[0]?.args[3] ?? ""))).toBe(false);
    expect([calls[0]?.live, loaded.childPids()]).toEqual([1, []]);
    expect(events.filter((e) => e.kind === "wake").map((e) => e.attrs?.phrase)).toEqual(["hey coach"]);
  });
});
