import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseEventLog } from "./event-log.js";
import { runReplay } from "./run.js";
import type { Clip } from "./schemas.js";

const clip: Clip = {
  id: "synthetic-run",
  set: "core",
  kind: "audio",
  sha256: "0".repeat(64),
  bytes: 0,
  ext: "wav",
  format: { sampleRate: 16_000, channels: 1, durationUs: 100_000 },
  source: { type: "generated", recipe: "fixture", params: {}, inputs: [], tools: {} },
  licence: { spdx: "CC0-1.0", readOn: "2026-01-01" },
  labels: {},
};

describe("runReplay", () => {
  it("logs every frame and each emit stamped at the latest frame, and writes the same events as JSONL", async () => {
    let now = 7n;
    const clock = () => (now += 1_000n);
    const logPath = join(await mkdtemp(join(tmpdir(), "media-replay-")), "run.jsonl");
    let flushed = false;

    const run = await runReplay({
      clip,
      tracks: { audio: { samples: new Float32Array(1_600), sampleRate: 16_000 } },
      tailSilenceUs: 0,
      realtime: false,
      clock,
      logPath,
      pipeline: (emit) => ({
        push: (frame) => (frame.index === 3 ? emit("endpoint", { reason: "fixture" }) : undefined),
        flush: () => {
          flushed = true;
        },
      }),
    });

    expect(flushed).toBe(true);
    expect(run.events.filter((e) => e.kind === "frame")).toHaveLength(5);
    const endpoint = run.events.find((e) => e.kind === "endpoint");
    expect(endpoint?.clip_t_us).toBe(60_000);
    expect(BigInt(endpoint?.host_ns ?? "0")).toBeGreaterThan(7n);
    expect(parseEventLog(await readFile(logPath, "utf8"))).toEqual(run.events);
  });
});
