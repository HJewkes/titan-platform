import { mkdirSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { encodeWav } from "@titan-design/speech-tts";
import { describe, expect, it } from "vitest";
import type { CommandRunner } from "./command.js";
import { tempRoot } from "./fixtures.test-helpers.js";
import { cutWindows, importAmi, labelTurns, parseWords } from "./import-ami.js";
import type { Fetch } from "./import-common.js";
import type { AmiSpec } from "./import-spec.js";

// Invented words in the NXT layout. A pauses 400 ms and resumes; B takes over 400 ms after A stops, pauses only
// 100 ms inside its own turn, and A cuts in 100 ms after B: too short a gap to be a boundary.
const WORDS = {
  A: [
    '<w nite:id="X.A.words0" starttime="1.00" endtime="1.50">clamp</w>',
    '<w nite:id="X.A.words1" starttime="1.50" endtime="1.50" punc="true">,</w>',
    '<vocalsound nite:id="X.A.words2" starttime="1.60" endtime="1.70" type="laugh"/>',
    '<w nite:id="X.A.words3" starttime="1.90" endtime="2.40">bracket</w>',
    '<w nite:id="X.A.words4" starttime="3.70" endtime="3.90">right</w>',
  ],
  B: ['<w nite:id="X.B.words0" starttime="2.80" endtime="3.20">sand</w>', '<w nite:id="X.B.words1" starttime="3.30" endtime="3.60">it</w>'],
};

const wordsXml = (channel: keyof typeof WORDS): string => `<?xml version="1.0"?>\n<nite:root>\n${WORDS[channel].join("\n")}\n</nite:root>\n`;
const allWords = () => [...parseWords(wordsXml("A"), "A"), ...parseWords(wordsXml("B"), "B")];

const spec: AmiSpec = {
  licence: { spdx: "CC-BY-4.0", url: "https://creativecommons.org/licenses/by/4.0/", readAt: "https://example.org/licence", readOn: "2026-01-01", attribution: "a corpus" },
  page: "https://example.org/download/",
  annotations: { url: "https://example.org/annotations.zip", bytes: 3, release: "manual-9" },
  mixUrl: "https://example.org/{meeting}/{meeting}.mix.wav",
  meetings: ["XX1234a"],
  meetSet: "ami-meet",
  turnsSet: "ami-turns",
  windowSeconds: 2,
  minGapMs: 300,
  leadMs: 200,
  maxTailMs: 3000,
};

const s = (seconds: number): number => Math.round(seconds * 1e6);

describe("AMI turn labels from word timings", () => {
  it("drops punctuation and non-word elements and reads times in microseconds", () => {
    expect(parseWords(wordsXml("A"), "A").map((w) => [w.t0_us, w.t1_us])).toEqual([[s(1), s(1.5)], [s(1.9), s(2.4)], [s(3.7), s(3.9)]]);
  });

  it("labels a 400 ms same-speaker gap a pause and a speaker change after 400 ms complete", () => {
    const turns = labelTurns(allWords(), 300_000);

    expect(turns).toEqual([
      { t0_us: s(1), t1_us: s(1.5), end: "pause" },
      { t0_us: s(1.9), t1_us: s(2.4), end: "complete" },
      { t0_us: s(2.8), t1_us: s(3.9), end: "complete" },
    ]);
  });

  it("cuts windows of whole turns that open before the first word and close in the silence after the last", () => {
    const turns = labelTurns(allWords(), 300_000);

    const windows = cutWindows(turns, { windowUs: s(2), leadUs: s(0.2), maxTailUs: s(3), durationUs: s(10) });

    expect(windows.map((w) => [w.startSample, w.endSample])).toEqual([[12_800, 41_600], [41_600, 110_400]]);
    expect(windows[0]!.turns).toEqual([
      { t0_us: s(0.2), t1_us: s(0.7), end: "pause" },
      { t0_us: s(1.1), t1_us: s(1.6), end: "complete" },
    ]);
    expect(windows[1]!.turns).toEqual([{ t0_us: s(0.2), t1_us: s(1.3), end: "complete" }]);
  });
});

/** Fakes unzip (writes the two words files) and ffmpeg (a 10 s meeting, or the samples an atrim asks for). */
function fakeTools(calls: string[][]): CommandRunner {
  return async (command, args) => {
    calls.push([command, ...args]);
    if (command === "unzip") {
      const dir = join(args[args.indexOf("-d") + 1]!, "words");
      mkdirSync(dir, { recursive: true });
      for (const channel of ["A", "B"] as const) writeFileSync(join(dir, `XX1234a.${channel}.words.xml`), wordsXml(channel));
    }
    if (command === "ffmpeg") {
      const trim = /atrim=start_sample=(\d+):end_sample=(\d+)/.exec(args.join(" "));
      const length = trim ? Number(trim[2]) - Number(trim[1]) : 160_000;
      await writeFile(args.at(-1)!, encodeWav({ samples: new Float32Array(length), sampleRate: 16_000 }));
    }
    return { stdout: "" };
  };
}

describe("importAmi", () => {
  it("writes the whole mix as not addressed and each window with its turns, from the meeting's own URL", async () => {
    const calls: string[][] = [];
    const urls: string[] = [];
    const fetch: Fetch = (url) => (urls.push(url), Promise.resolve(new Response("abc")));

    const rows = await importAmi(spec, { root: tempRoot(), run: fakeTools(calls), fetch, today: "2026-01-02" });

    expect(rows.map((r) => [r.id, r.format.durationUs])).toEqual([["ami-meet/XX1234a", s(10)], ["ami-turns/XX1234a/w000", s(1.8)], ["ami-turns/XX1234a/w001", s(4.3)]]);
    expect(rows[0]!.labels).toEqual({ addressed: false });
    expect(rows[2]!.labels).toEqual({ turns: [{ t0_us: s(0.2), t1_us: s(1.3), end: "complete" }], addressed: false });
    expect(rows[1]!.source).toMatchObject({ type: "public", url: "https://example.org/XX1234a/XX1234a.mix.wav", upstreamId: "XX1234a/w000", revision: "manual-9" });
    expect(urls).toEqual(["https://example.org/annotations.zip", "https://example.org/XX1234a/XX1234a.mix.wav"]);
    expect(calls.find(([c]) => c === "unzip")).toContain("words/XX1234a.*.words.xml");
  });
});
