import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { CaptureCostDeps } from "./capture-cost.js";
import { addRigCommands } from "./cli.js";

const S = 1_000_000_000n;
/** hrtime at spawn: this fake host has slept an hour since boot, so continuous time runs 3600 s ahead of absolute. */
const SPAWN_CONT_NS = 8600n * S;
const SLEPT_S = 3600;
const SPAWN_ABS_S = 5000;
const FRAME_BYTES = 320 * 180;

interface Emit {
  atMs: number;
  stream: "stdout" | "stderr";
  data: string | Buffer;
}

interface Harness {
  deps: CaptureCostDeps;
  lines: string[];
  spawned: { command: string; args: readonly string[] }[];
}

/** A fake capture child whose output is played at fake hrtimes while the run "sleeps"; `exitEarly` ends it first. */
function harness(script: readonly Emit[], exitEarly?: number): Harness {
  let clock = SPAWN_CONT_NS;
  const lines: string[] = [];
  const spawned: Harness["spawned"] = [];
  let child: { stdout: PassThrough; stderr: PassThrough; exit: (code: number | null) => void } | undefined;
  const spawn: NonNullable<CaptureCostDeps["spawn"]> = (command, args) => {
    spawned.push({ command, args });
    let exit: (code: number | null) => void = () => undefined;
    const done = new Promise<number | null>((resolve) => (exit = resolve));
    child = { stdout: new PassThrough(), stderr: new PassThrough(), exit };
    return { pid: 4242, stdout: child.stdout, stderr: child.stderr, done, stop: () => exit(null) };
  };
  const play = async (): Promise<void> => {
    for (const e of script) {
      clock = SPAWN_CONT_NS + BigInt(Math.round(e.atMs * 1e6));
      child![e.stream].write(e.data);
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const sleep = async (): Promise<void> => {
    await play();
    if (exitEarly !== undefined) {
      child!.exit(exitEarly);
      await new Promise(() => undefined);
    }
  };
  const probe: NonNullable<CaptureCostDeps["probe"]> = () => ({
    now: () => clock,
    // 10 % of one core in this process, 5 % in the child.
    cpuUsage: () => ({ user: Number(clock - SPAWN_CONT_NS) / 1e4, system: 0 }),
    rssBytes: () => 20 * 2 ** 20,
    children: () => Promise.resolve({ cpu: 5, rssBytes: 10 * 2 ** 20 }),
  });
  return { deps: { write: (l) => lines.push(l), spawn, probe, now: () => clock, sleep }, lines, spawned };
}

async function run(h: Harness, args: string[]): Promise<Record<string, unknown>> {
  const program = new Command("t").exitOverride();
  addRigCommands(program, h.deps);
  await program.parseAsync(["rig", "capture-cost", "--repeat", "1", ...args], { from: "user" });
  return z.record(z.string(), z.unknown()).parse(JSON.parse(h.lines[0]!));
}

const showinfo = (n: number, ptsS: number): string => `[Parsed_showinfo_0 @ 0x1] n:${String(n).padStart(4)} pts:${Math.round(ptsS * 1e6)} pts_time:${ptsS.toFixed(6)} duration:33333\n`;

/** Camera frames at 30 fps from 10.5 s after spawn, each logged 40 ms after capture; every third reaches stdout. */
function cameraScript(ptsBaseS: number, skip: readonly number[] = []): Emit[] {
  const script: Emit[] = [];
  for (let k = 0; k < 45; k++) {
    if (skip.includes(k)) continue;
    const tS = 10.5 + k / 30;
    script.push({ atMs: tS * 1000 + 40, stream: "stderr", data: showinfo(k, ptsBaseS + tS) });
    if (k % 3 === 0) script.push({ atMs: tS * 1000 + 45, stream: "stdout", data: Buffer.alloc(FRAME_BYTES) });
  }
  return script;
}

function clocksFile(): string {
  const path = join(mkdtempSync(join(tmpdir(), "capture-cost-")), "clk.jsonl");
  const abs = BigInt(SPAWN_ABS_S) * S;
  writeFileSync(path, [0n, 1n].map((i) => JSON.stringify({ abs: (abs + i * S).toString(), cont: (SPAWN_CONT_NS + i * S).toString() })).join("\n"));
  return path;
}

describe("rig capture-cost, ffmpeg camera route", () => {
  it("names the host-absolute clock when pts_time is mach_absolute seconds, and host-continuous when it is offset by the sleep", async () => {
    const absolute = await run(harness(cameraScript(SPAWN_ABS_S)), ["--route", "ffmpeg-cam", "--device", "Test Camera", "--clocks", clocksFile()]);
    const continuous = await run(harness(cameraScript(SPAWN_ABS_S + SLEPT_S)), ["--route", "ffmpeg-cam", "--device", "Test Camera", "--clocks", clocksFile()]);

    expect(absolute.clock).toEqual({ verdict: "host-absolute", lagMs: 40 });
    expect(continuous.clock).toEqual({ verdict: "host-continuous", lagMs: 40 });
  });

  it("reports the clock as unknown when no probe clock pairs are given", async () => {
    const report = await run(harness(cameraScript(SPAWN_ABS_S)), ["--route", "ffmpeg-cam", "--device", "Test Camera"]);

    expect(report.clock).toEqual({ verdict: "unknown" });
  });

  it("counts frames missing from the pts sequence as dropped, and frames delivered to Node at the output rate", async () => {
    const report = await run(harness(cameraScript(SPAWN_ABS_S, [10, 11])), ["--route", "ffmpeg-cam", "--device", "Test Camera", "--fps", "10"]);

    expect(report).toMatchObject({ unit: "frame", dropped: 2, count: 15, perSecond: 10, intervalP50Ms: 100 });
  });

  it("counts a frame split across pipe chunks once, when its last byte arrives", async () => {
    const half = Buffer.alloc(FRAME_BYTES / 2);
    const script: Emit[] = [10_100, 10_150, 10_200, 10_250].map((atMs) => ({ atMs, stream: "stdout", data: half }));

    const report = await run(harness(script), ["--route", "ffmpeg-cam", "--device", "Test Camera"]);

    expect(report).toMatchObject({ count: 2, intervalP50Ms: 100, firstDataMs: 10_150 });
  });

  it("asks ffmpeg for grey frames at the scaled size, showinfo ahead of the rate change, and writes no frames to disk", async () => {
    const h = harness(cameraScript(SPAWN_ABS_S));
    await run(h, ["--route", "ffmpeg-cam", "--device", "Test Camera", "--fps", "30"]);

    expect(h.spawned[0]!.command).toBe("ffmpeg");
    expect(h.spawned[0]!.args).toEqual(expect.arrayContaining(["-i", "Test Camera:none", "-copyts", "showinfo,fps=30,scale=320:180,format=gray", "rawvideo", "-"]));
  });
});

describe("rig capture-cost, sox mic route", () => {
  const soxScript = (): Emit[] => [
    { atMs: 600, stream: "stdout", data: Buffer.alloc(1920) },
    ...Array.from({ length: 51 }, (_, i): Emit => ({ atMs: 10_000 + i * 20, stream: "stdout", data: Buffer.alloc(1920) })),
  ];

  it("reports first data after spawn, steady chunk cadence after the warm-up, and CPU and RSS of Node plus the sox child", async () => {
    const h = harness(soxScript());
    const out = join(mkdtempSync(join(tmpdir(), "capture-cost-")), "report.json");

    const report = await run(h, ["--route", "sox-mic", "--device", "Test Mic", "--out", out]);

    expect(report).toMatchObject({ unit: "chunk", firstDataMs: 600, count: 51, perSecond: 50, intervalP50Ms: 20, cpuP50: 15, rssMb: 30 });
    expect(report.clock).toEqual({ verdict: "arrival-only" });
    expect(h.spawned[0]!.args).toEqual(expect.arrayContaining(["coreaudio", "Test Mic", "48000", "raw"]));
    expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({ route: "sox-mic", repeats: [{ repeat: 1, count: 51 }] });
  });

  it("fails with the child's stderr when it exits before the run ends", async () => {
    const h = harness([{ atMs: 50, stream: "stderr", data: "sox FAIL formats: can't open input device\n" }], 2);

    await expect(run(h, ["--route", "sox-mic", "--device", "Test Mic"])).rejects.toThrow(/sox exited with code 2 .*can't open input device/);
  });
});

describe("rig capture-cost routes", () => {
  it("refuses a probe route that is not built yet, naming what it waits for, before spawning anything", async () => {
    const h = harness([]);

    await expect(run(h, ["--route", "probe-vp", "--device", "Test Mic"])).rejects.toThrow(/route probe-vp is not built yet: it needs the audio probe client/);
    expect(h.spawned).toEqual([]);
  });

  it("refuses an unknown route and lists the known ones", async () => {
    await expect(run(harness([]), ["--route", "webcam", "--device", "x"])).rejects.toThrow(/unknown route webcam; known: sox-mic, ffmpeg-cam, probe-bypass/);
  });
});
