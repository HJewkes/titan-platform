import { mkdtempSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeTts, type TtsProvider } from "@titan-design/speech-tts";
import type { CommandRunner } from "./command.js";
import { checkSpec, CorpusSpecSchema, type CorpusSpec } from "./spec.js";
import { ttsSpeechStep, type SpeechStep } from "./speech.js";

const LICENCE = { spdx: "CC0-1.0", readOn: "2026-01-01" };

const TEST_RIG = {
  replies: [{ id: "r01", text: "I ran the suite in the worktree and two tests fail", terms: ["worktree"] }],
  owner: {
    interruption: [{ id: "i01", text: "Hold on, use pnpm", terms: ["pnpm"] }],
    stop: [{ id: "s01", text: "Stop." }],
    backchannel: [{ id: "b01", text: "Okay." }],
  },
};

const TEST_KEYWORD = {
  phrases: ["hey bolt"],
  gapMs: 150,
  snrDb: 5,
  carriers: [{ id: "k01", text: "tighten the clamp" }],
  nearMisses: [{ id: "n01", text: "the bolts are loose" }],
};

/**
 * A small spec over the fake TTS's `fake-a` voice: two utterances, one three-phrase turn script, short noise, and rig
 * sets at 24 kHz with the owner in `fake-b`.
 */
export function testSpec(): CorpusSpec {
  return checkSpec(
    CorpusSpecSchema.parse({
      scripts: {
        utterances: [
          { id: "p01", kind: "plain", text: "Hand me the clamp" },
          { id: "t01", kind: "technical", text: "Run pnpm in the worktree", terms: ["pnpm"] },
        ],
        turns: [{ id: "u01", phrases: ["So", "the bracket", "is loose"] }],
        keyword: TEST_KEYWORD,
        rig: TEST_RIG,
      },
      terms: {
        terms: [
          { term: "pnpm", written: "pnpm", spoken: "p n p m", aliases: ["pnpm", "p n p m"] },
          { term: "worktree", written: "worktree", spoken: "work tree", aliases: ["worktree"] },
        ],
      },
      voices: {
        voices: [
          { id: "fake-a", engine: "fake", speed: 1, licence: LICENCE },
          { id: "fake-b", engine: "fake", speed: 1, licence: LICENCE },
        ],
        sets: { "gen-tech": ["fake-a"], "gen-turns": ["fake-a"], "gen-keyword": ["fake-a"], "rig-replies": ["fake-a"], "owner-sim": ["fake-b"] },
        sampleRates: { "rig-replies": 24_000, "owner-sim": 24_000 },
      },
      pauses: { gapsMs: [300, 900], leadingMs: 300, trailingMs: 1500 },
      noise: {
        seed: 7,
        snrDb: [5],
        bedSeconds: 2,
        beds: [{ id: "pink", kind: "pink", levelDbfs: -20 }],
        mix: { voice: "fake-a", kind: "technical" },
        quiet: [{ id: "silence", kind: "silence", seconds: 1 }],
      },
      video: { clips: [{ id: "v1", width: 64, height: 36, fps: 10, seconds: 3, box: 8, start: [0, 0], moves: [{ t0Ms: 1000, t1Ms: 1500, to: [40, 20] }] }] },
    }),
  );
}

export function fakeSpeech(provider: TtsProvider = fakeTts()): ReadonlyMap<string, SpeechStep> {
  return new Map([["fake", ttsSpeechStep(provider, "fake", () => Promise.resolve({ fake: "1" }))]]);
}

/** Answers `ffmpeg -version` and writes the argument list as the "video", so equal arguments give equal bytes. */
export const fakeFfmpeg: CommandRunner = async (command, args) => {
  if (args[0] === "-version") return { stdout: "ffmpeg version test\n" };
  await writeFile(args.at(-1)!, `${command} ${args.slice(0, -1).join(" ")}`);
  return { stdout: "" };
};

export const tempRoot = (): string => mkdtempSync(join(tmpdir(), "perception-corpus-"));
