import { mkdirSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { encodeWav } from "@titan-design/speech-tts";
import { describe, expect, it } from "vitest";
import type { CommandRunner } from "./command.js";
import { tempRoot } from "./fixtures.test-helpers.js";
import type { Fetch } from "./import-common.js";
import { importLibriSpeech, memberPaths, parseTranscripts } from "./import-librispeech.js";
import type { LibriSpeechSpec } from "./import-spec.js";

// Invented ids and text; the layout mirrors a LibriSpeech split.
const TRANSCRIPT = ["4471-90210-0000 THE KETTLE SANG ON THE STOVE", "4471-90210-0001 SHE LEFT THE GATE OPEN", ""].join("\n");

const spec: LibriSpeechSpec = {
  licence: { spdx: "CC-BY-4.0", url: "https://creativecommons.org/licenses/by/4.0/", readAt: "https://example.org/12/", readOn: "2026-01-01", attribution: "a corpus" },
  page: "https://example.org/12/",
  archives: { "test-x": { url: "https://example.org/test-x.tar.gz", bytes: 3 } },
  sets: { "ls-x": { archive: "test-x", addressed: false, utterances: ["4471-90210-0001"] } },
};

describe("parseTranscripts", () => {
  it("maps each line to its utterance id, speaker, chapter and transcript", () => {
    const utterances = parseTranscripts(TRANSCRIPT);

    expect(utterances.get("4471-90210-0001")).toEqual({ id: "4471-90210-0001", speaker: "4471", chapter: "90210", transcript: "SHE LEFT THE GATE OPEN" });
    expect(utterances.size).toBe(2);
  });

  it("places an utterance's flac and its chapter transcript under speaker and chapter", () => {
    expect(memberPaths("test-x", "4471-90210-0001")).toEqual({
      flac: "LibriSpeech/test-x/4471/90210/4471-90210-0001.flac",
      transcript: "LibriSpeech/test-x/4471/90210/4471-90210.trans.txt",
    });
  });
});

/** Fakes tar (writes the transcript) and ffmpeg (writes a one-second WAV). */
function fakeTools(calls: string[][]): CommandRunner {
  return async (command, args) => {
    calls.push([command, ...args]);
    if (command === "tar") {
      const dir = join(args[args.indexOf("-C") + 1]!, "LibriSpeech/test-x/4471/90210");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "4471-90210.trans.txt"), TRANSCRIPT);
    }
    if (command === "ffmpeg") await writeFile(args.at(-1)!, encodeWav({ samples: new Float32Array(16_000), sampleRate: 16_000 }));
    return { stdout: "" };
  };
}

describe("importLibriSpeech", () => {
  it("extracts only the picked members and labels each clip with its transcript, speaker and addressed flag", async () => {
    const root = tempRoot();
    const calls: string[][] = [];
    const fetch: Fetch = () => Promise.resolve(new Response("abc"));

    const [clip, ...rest] = await importLibriSpeech(spec, { root, run: fakeTools(calls), fetch, today: "2026-01-02" });

    expect(rest).toEqual([]);
    expect(clip).toMatchObject({ id: "ls-x/4471-90210-0001", set: "ls-x", bytes: 32_044, format: { durationUs: 1_000_000 } });
    expect(clip!.labels).toEqual({ transcript: "SHE LEFT THE GATE OPEN", speaker: "4471", addressed: false });
    expect(clip!.source).toMatchObject({ type: "public", upstreamId: "test-x/4471-90210-0001", retrieved: "2026-01-02" });
    expect(calls.find(([c]) => c === "tar")!.slice(-2)).toEqual(["LibriSpeech/test-x/4471/90210/4471-90210-0001.flac", "LibriSpeech/test-x/4471/90210/4471-90210.trans.txt"]);
  });

  it("refuses an archive whose download is not the size public.json records", async () => {
    const fetch: Fetch = () => Promise.resolve(new Response("abcd"));

    await expect(importLibriSpeech(spec, { root: tempRoot(), run: fakeTools([]), fetch, today: "2026-01-02" })).rejects.toThrow(/expected 3 bytes, got 4/);
  });
});
