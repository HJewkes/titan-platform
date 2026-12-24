import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "../cli.js";
import type { CommandRunner } from "./command.js";
import { tempRoot } from "./fixtures.test-helpers.js";
import type { Fetch } from "./import-common.js";
import { importPulled, parseTime, trimArgs, YT_DLP_MISSING } from "./import-pulled.js";

const missingYtDlp: CommandRunner = (command) => {
  const error = Object.assign(new Error(`spawn ${command} ENOENT`), { code: "ENOENT" });
  return Promise.reject(error);
};

const pulledSpec = { licence: { spdx: "youtube-standard", url: "https://example.org/terms", readAt: "https://example.org/terms", readOn: "2026-01-01" } };
const noFetch: Fetch = () => Promise.reject(new Error("no network in tests"));
const req = { url: "https://example.org/watch?v=x", name: "bench-1", set: "video-pulled", start: "1:05", end: "75.5", kind: "audio" as const };

describe("importPulled", () => {
  it("exits with a plain message, pulling nothing, when yt-dlp is not installed", async () => {
    await expect(importPulled(pulledSpec, { root: tempRoot(), run: missingYtDlp, fetch: noFetch, today: "2026-01-02" }, req)).rejects.toThrow(YT_DLP_MISSING);
  });

  it("rejects an end that is not after the start before running anything", async () => {
    await expect(importPulled(pulledSpec, { root: tempRoot(), run: missingYtDlp, fetch: noFetch, today: "2026-01-02" }, { ...req, end: "1:00" })).rejects.toThrow(/not after start/);
  });
});

describe("parseTime", () => {
  it("reads seconds and [hh:]mm:ss as integer microseconds", () => {
    expect([parseTime("75.5"), parseTime("1:05"), parseTime("01:00:00")]).toEqual([75_500_000, 65_000_000, 3_600_000_000]);
  });
});

describe("trimArgs", () => {
  it("cuts the requested range into a 16 kHz mono WAV", () => {
    const args = trimArgs("in.webm", "out.wav", req);

    expect(args.join(" ")).toContain("-ss 1:05 -to 75.5");
    expect(args.join(" ")).toContain("-ac 1 -ar 16000 -c:a pcm_s16le");
  });
});

describe("corpus import pulled", () => {
  it("exits non-zero with the yt-dlp message and leaves the manifest unwritten", async () => {
    const errors: string[] = [];
    const manifest = join(tempRoot(), "manifest.json");
    const deps = { write: () => undefined, run: missingYtDlp, speechSteps: () => Promise.reject(new Error("unused")), env: {}, fetch: noFetch, freeBytes: () => Promise.resolve(1e12) };
    const argv = ["corpus", "import", "pulled", "--url", req.url, "--start", "0", "--end", "5", "--name", "bench-1", "--manifest", manifest, "--root", tempRoot()];

    const code = await runCli(argv, () => undefined, (e) => errors.push(e), deps);

    expect(code).toBe(1);
    expect(errors).toEqual([YT_DLP_MISSING]);
    expect(existsSync(manifest)).toBe(false);
  });
});
