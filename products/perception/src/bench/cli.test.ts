import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { runCli } from "../cli.js";
import { fakeFfmpeg, fakeSpeech } from "../corpus/fixtures.test-helpers.js";
import type { ReplayCliDeps } from "../replay/cli.js";
import { memoryLoader, RATE, syntheticClip, toneTurns } from "../replay/fixtures.test-helpers.js";
import { loadPipeline } from "../replay/pipelines/index.js";
import type { BenchCliDeps } from "./cli.js";
import type { ResourceProbe } from "./resources.js";

const DURATION_US = 3_000_000;
const TURNS = [{ t0_us: 300_000, t1_us: 1_000_000, end: "complete" as const }];
const Report = z.looseObject({ params: z.object({ id: z.string(), label: z.string() }), hostRole: z.string(), rows: z.array(z.looseObject({ resources: z.unknown() })) });

let ticks = 0n;
const probe = (): ResourceProbe => ({ now: () => (ticks += 1_000_000n), cpuUsage: () => ({ user: Number(ticks / 2000n), system: 0 }), rssBytes: () => 2 ** 20 });

function setup(loader?: ReplayCliDeps["loader"]) {
  const dir = mkdtempSync(join(tmpdir(), "bench-cli-"));
  const clip = syntheticClip({ id: "gen-turns/one", set: "gen-turns", durationUs: DURATION_US, labels: { turns: TURNS } });
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ version: 1, clips: [clip] }));
  const lines: string[] = [];
  const replay: ReplayCliDeps = {
    write: (line) => lines.push(line),
    env: { PERCEPTION_HOST_ROLE: "server" },
    stdout: new PassThrough(),
    gitSha: () => Promise.resolve("0".repeat(40)),
    loader: loader ?? (() => memoryLoader(new Map([[clip.id, { audio: { samples: toneTurns(TURNS, DURATION_US), sampleRate: RATE } }]]))),
    pipeline: loadPipeline,
    probe,
  };
  const bench: BenchCliDeps = { write: replay.write, env: {}, fetch: () => Promise.reject(new Error("no network")), freeBytes: () => Promise.resolve(0), extract: () => { throw new Error("unused"); } };
  const corpus = { write: () => undefined, run: fakeFfmpeg, speechSteps: () => Promise.resolve(fakeSpeech()), env: {} };
  const cli = (argv: string[]) => runCli(argv, replay.write, replay.write, corpus, replay, bench);
  return { dir, cli };
}

describe("titan-perception bench over a replay run", () => {
  it("runs a params row with resources sampled, writes clips.txt, and tables the run", async () => {
    const { dir, cli } = setup();
    const out = join(dir, "run");

    const ran = await cli(["replay", "run", "--set", "gen-turns", "--pipeline", "energy-endpointer", "--params", "energy-500", "--sample-resources", "--manifest", join(dir, "manifest.json"), "--out", out]);
    const tabled = await cli(["bench", "table", "--runs", out, "--out", join(dir, "results.md")]);

    expect([ran, tabled]).toEqual([0, 0]);
    expect(readFileSync(join(out, "clips.txt"), "utf8")).toBe("gen-turns/one\n");
    const report = Report.parse(JSON.parse(readFileSync(join(out, "report.json"), "utf8")));
    expect(report.params).toEqual({ id: "energy-500", label: "-40 dBFS, 500 ms silence" });
    expect(report.hostRole).toBe("server");
    expect(report.rows[0]!.resources).toMatchObject({ cpuPct: { p50: 50 } });
    expect(readFileSync(join(dir, "results.md"), "utf8")).toMatch(/\| E1 End-of-turn recall .* \| energy-500 \(-40 dBFS, 500 ms silence\) \| gen-turns \| generated \| 1 \|.*\| run\/clips\.txt \| server \|/);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("stops sampling when a sampled replay fails, so the process can exit", async () => {
    vi.useFakeTimers();
    const { dir, cli } = setup(() => {
      throw new Error("no corpus here");
    });

    const code = await cli(["replay", "run", "--set", "gen-turns", "--pipeline", "energy-endpointer", "--sample-resources", "--manifest", join(dir, "manifest.json"), "--out", join(dir, "run")]);

    expect(code).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("refuses a params row written for another pipeline", async () => {
    const { dir, cli } = setup();

    const code = await cli(["replay", "run", "--set", "gen-turns", "--pipeline", "batch-whisper", "--params", "energy-500", "--manifest", join(dir, "manifest.json"), "--out", join(dir, "run")]);

    expect(code).toBe(1);
  });
});
