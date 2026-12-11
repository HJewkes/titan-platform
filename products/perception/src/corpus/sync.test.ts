import { readFileSync, writeFileSync } from "node:fs";
import { clipPath, type Clip } from "@titan-design/media-replay";
import { describe, expect, it } from "vitest";
import { buildCorpus } from "./build.js";
import type { CommandRunner } from "./command.js";
import { fakeFfmpeg, fakeSpeech, tempRoot, testSpec } from "./fixtures.test-helpers.js";
import { fetchCorpus, MIN_FREE_BYTES, pushCorpus } from "./sync.js";
import { verifyCorpus } from "./verify.js";

async function builtCorpus(): Promise<{ root: string; clips: Clip[] }> {
  const root = tempRoot();
  const { manifest } = await buildCorpus(["gen-tech", "gen-quiet"], { spec: testSpec(), root, speech: fakeSpeech(), run: fakeFfmpeg, previous: [] });
  return { root, clips: manifest.clips };
}

function flipFirstDataByte(root: string, clip: Clip): void {
  const path = clipPath(root, clip.sha256, clip.ext);
  const bytes = readFileSync(path);
  bytes[44] = bytes[44]! ^ 0xff;
  writeFileSync(path, bytes);
}

const recordingRunner = (calls: { args: readonly string[]; input?: string }[]): CommandRunner => (_command, args, input) => {
  calls.push({ args, ...(input === undefined ? {} : { input }) });
  return Promise.resolve({ stdout: "" });
};

describe("corpus verify", () => {
  it("prints one PASS line per intact set and a FAIL line naming the corrupt clip", async () => {
    const { root, clips } = await builtCorpus();
    flipFirstDataByte(root, clips.find((c) => c.id === "gen-tech/p01/fake-a")!);

    const result = await verifyCorpus(clips, root, ["gen-quiet", "gen-tech"]);

    expect(result.ok).toBe(false);
    expect(result.lines[0]).toBe("PASS gen-quiet 1/1 clips");
    expect(result.lines[1]).toBe("FAIL gen-tech 1/2 clips: 1 hash");
    expect(result.lines[2]).toMatch(/^ {2}hash gen-tech\/p01\/fake-a: expected /);
  });

  it("fails a requested set that has no rows in the manifest", async () => {
    const { root, clips } = await builtCorpus();
    const quiet = clips.filter((c) => c.set === "gen-quiet");

    const result = await verifyCorpus(quiet, root, ["gen-quiet", "gen-video"]);

    expect(result.ok).toBe(false);
    expect(result.lines).toEqual(["PASS gen-quiet 1/1 clips", "FAIL gen-video 0/0 clips: the manifest has no rows for this set"]);
  });

  it("fails when there is nothing to verify at all", async () => {
    const result = await verifyCorpus([], tempRoot(), []);

    expect(result).toEqual({ ok: false, lines: ["FAIL no clips to verify"], failures: [] });
  });
});

describe("corpus fetch and push", () => {
  it("refuses to fetch when the free space left would drop under 10 GiB", async () => {
    const { clips } = await builtCorpus();
    const calls: { args: readonly string[] }[] = [];
    const sync = { run: recordingRunner(calls), root: tempRoot(), remote: "example-host:/corpus", freeBytes: () => Promise.resolve(MIN_FREE_BYTES + 1000) };

    await expect(fetchCorpus(clips, sync)).rejects.toThrow(/refusing to fetch/);
    expect(calls).toEqual([]);
  });

  it("fetches only the blobs this host lacks, by hash path, with checksums on", async () => {
    const { root, clips } = await builtCorpus();
    flipFirstDataByte(root, clips[0]!);
    const calls: { args: readonly string[]; input?: string }[] = [];

    const result = await fetchCorpus(clips, { run: recordingRunner(calls), root, remote: "example-host:/corpus", freeBytes: () => Promise.resolve(2 * MIN_FREE_BYTES) });

    expect(result.fetched.map((c) => c.id)).toEqual([clips[0]!.id]);
    expect(calls[0]!.args).toContain("--checksum");
    expect(calls[0]!.input).toBe(`blobs/sha256/${clips[0]!.sha256.slice(0, 2)}/${clips[0]!.sha256}.wav\n`);
  });

  it("pushes the intact blobs and reports the rest as absent", async () => {
    const { root, clips } = await builtCorpus();
    flipFirstDataByte(root, clips[0]!);
    const calls: { args: readonly string[]; input?: string }[] = [];

    const result = await pushCorpus(clips, { run: recordingRunner(calls), root, remote: "example-host:/corpus" });

    expect(result.absent.map((c) => c.id)).toEqual([clips[0]!.id]);
    expect(calls[0]!.args.slice(-2)).toEqual([`${root}/`, "example-host:/corpus/"]);
    expect(calls[0]!.input!.trim().split("\n")).toHaveLength(clips.length - 1);
  });
});
