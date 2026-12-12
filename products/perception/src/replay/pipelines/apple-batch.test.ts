import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { PacedFrame, ReplayEventKind } from "@titan-design/media-replay";
import { describe, expect, it } from "vitest";
import { defaultBenchDir, paramsRow } from "../../bench/rules.js";
import { appleText, loadAppleBatch, type AppleBatchDeps } from "./apple-batch.js";
import { segmenterOptions, type SileroSegments, type SttContext } from "./stt-common.js";
import type { RunProgram } from "./whisper-cli.js";

const ctx: SttContext = { modelDir: "/nonexistent", models: { diskFloorGiB: 20, models: [] }, terms: [] };
const frame: PacedFrame = { kind: "audio", t_us: 0, samples: new Float32Array(320), sampleRate: 16_000, tail: false, index: 0, scheduled_ns: 0n, host_ns: 0n, lateness_ns: 0n };
const oneSegment = (): SileroSegments => ({ push: () => Promise.resolve([new Int16Array(1600)]), flush: () => [] });
const toolJson = (...words: string[]) => JSON.stringify({ locale: "en-US", os_build: "macOS 26", recogniser: "apple-speechtranscriber", words: words.map((text, i) => ({ text, start: i, end: i + 0.5, confidence: 0.9 })) });

function deps(run: RunProgram, platform: NodeJS.Platform = "darwin"): AppleBatchDeps & { segmenterLoads: number } {
  const out = { platform, run, segmenterLoads: 0, segments: () => ((out.segmenterLoads += 1), oneSegment) };
  return out;
}

async function replayOneSegment(run: RunProgram): Promise<{ kinds: ReplayEventKind[]; attrs: unknown[] }> {
  const kinds: ReplayEventKind[] = [];
  const attrs: unknown[] = [];
  const pipeline = loadAppleBatch({}, ctx, deps(run)).create((kind, a) => {
    kinds.push(kind);
    attrs.push(a);
  });
  await pipeline.push(frame);
  await pipeline.flush();
  return { kinds, attrs };
}

describe("apple-batch", () => {
  it("refuses on a host that is not macOS before loading the segmenter", () => {
    const fake = deps(() => Promise.resolve(toolJson("hi")), "linux");

    expect(() => loadAppleBatch({}, ctx, fake)).toThrow(/only on macOS.*linux/);
    expect(fake.segmenterLoads).toBe(0);
  });

  it("runs the transcriber on each segment's WAV and emits the joined words as one final", async () => {
    const calls: (readonly string[])[] = [];
    const run: RunProgram = (_file, args) => (calls.push(args), Promise.resolve(toolJson("turn", " the ", "lamp", "on")));

    const { kinds, attrs } = await replayOneSegment(run);

    expect(kinds).toEqual(["endpoint", "final"]);
    expect(attrs[1]).toEqual({ text: "turn the lamp on" });
    expect(calls[0]?.slice(0, 2)).toEqual(["transcribe", "en-US"]);
    expect(calls[0]?.[2]).toMatch(/segment\.wav$/);
  });

  it("turns a non-zero exit into a note with the error and no final, and removes the scratch WAV", async () => {
    const files: string[] = [];
    const run: RunProgram = (_file, args) => {
      files.push(args[2] ?? "");
      return Promise.reject(new Error("Command failed: speech assets for en-US are supported (exit 3)"));
    };

    const { kinds, attrs } = await replayOneSegment(run);

    expect(kinds).toEqual(["endpoint", "note"]);
    expect(String((attrs[1] as { error: unknown }).error)).toContain("exit 3");
    expect(files.map((f) => existsSync(dirname(f)))).toEqual([false]);
  });
});

describe("appleText", () => {
  it("rejects output without a words list instead of reading it as an empty transcript", () => {
    expect(() => appleText(JSON.stringify({ recogniser: "apple-speechtranscriber" }))).toThrow(/no words list/);
    expect(appleText(toolJson())).toBe("");
  });
});

describe("the apple-batch params row", () => {
  it("segments with the same Silero row as the whisper rows, so finalisation latencies compare", () => {
    const rules = join(defaultBenchDir(), "pipelines.json");
    const apple = paramsRow(rules, "apple-batch", "apple-batch").params.segmenter;
    const whisper = paramsRow(rules, "whisper-server-small", "whisper-server").params.segmenter;

    expect(segmenterOptions(apple)).toEqual(segmenterOptions(whisper));
    expect(segmenterOptions(apple)).toHaveProperty("hangoverMs");
  });
});
