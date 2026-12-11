import type { Vad } from "@titan-design/speech-vad";
import { describe, expect, it } from "vitest";
import { memoryLoader, RATE, syntheticClip, toneTurns } from "../fixtures.test-helpers.js";
import { replayClips } from "../run.js";
import { matchWakePhrase, textKeyword } from "./text-keyword.js";

const PHRASES = ["hey coach", "hey claude", "coach", "claude"];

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
    const vad: Vad = { process: (f) => Promise.resolve(f.some((s) => Math.abs(s) > 3000) ? 0.9 : 0.05), reset: () => undefined };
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
