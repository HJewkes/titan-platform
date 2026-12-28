import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Vad } from "@titan-design/speech-vad";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defaultBenchDir } from "../../bench/rules.js";
import { floatToInt16, segmenterOptions, sileroSegments, termAliases, termsPrompt } from "./stt-common.js";

function countingVad(probability: number): Vad & { frames: number[] } {
  const frames: number[] = [];
  return { frames, process: (frame) => (frames.push(frame.length), Promise.resolve(probability)), reset: () => undefined };
}

describe("silero segments", () => {
  it("rebuffers 20 ms frames into 512-sample VAD frames and carries the remainder", async () => {
    const vad = countingVad(0);
    const segments = sileroSegments(vad, {});

    for (let i = 0; i < 3; i += 1) await segments.push(new Float32Array(320));

    expect(vad.frames).toEqual([512]);
    await segments.push(new Float32Array(320));
    expect(vad.frames).toEqual([512, 512]);
  });

  it("closes a segment after the hangover of silence that follows speech", async () => {
    let probability = 0.9;
    const vad: Vad = { process: () => Promise.resolve(probability), reset: () => undefined };
    const segments = sileroSegments(vad, { hangoverMs: 64, minSpeechMs: 0, preRollMs: 0 });
    const closed: Int16Array[] = [];

    for (let i = 0; i < 16; i += 1) closed.push(...(await segments.push(new Float32Array(320).fill(0.5))));
    probability = 0;
    for (let i = 0; i < 8; i += 1) closed.push(...(await segments.push(new Float32Array(320))));

    expect(closed).toHaveLength(1);
    expect(closed[0]?.[0]).toBe(16_384);
  });
});

describe("STT helpers", () => {
  it("scales and clips float samples to int16 by the 32768 full scale", () => {
    expect([...floatToInt16(new Float32Array([0.5, -1, 1.5]))]).toEqual([16_384, -32_768, 32_767]);
  });

  it("lists each alias once for hotwords and the written terms for the prompt", () => {
    const terms = [{ term: "pnpm", aliases: ["pnpm", "p n p m"] }, { term: "zod", aliases: ["zod", "pnpm"] }];

    expect(termAliases(terms)).toEqual(["pnpm", "p n p m", "zod"]);
    expect(termsPrompt(terms)).toBe("pnpm, zod");
  });

  it("gives every STT row in bench/pipelines.json the same segmenter, so finalisation latencies compare", () => {
    const Rows = z.object({ rows: z.array(z.object({ pipeline: z.string(), params: z.record(z.string(), z.unknown()) })) });
    const rule = Rows.parse(JSON.parse(readFileSync(join(defaultBenchDir(), "pipelines.json"), "utf8")));
    const segmenters = rule.rows.filter((r) => r.pipeline === "whisper-server" || r.params.endpoint === "segmenter").map((r) => segmenterOptions(r.params.segmenter));

    expect(segmenters.length).toBeGreaterThan(1);
    for (const segmenter of segmenters) expect(segmenter).toEqual(segmenters[0]);
    expect(segmenters[0]).toHaveProperty("hangoverMs");
  });
});
