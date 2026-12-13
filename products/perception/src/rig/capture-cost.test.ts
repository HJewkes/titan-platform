import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { Aec3Engine } from "./aec3.js";
import type { CaptureCostDeps } from "./capture-cost.js";
import { addRigCommands } from "./cli.js";
import { fakeProbeSpawner } from "./fake-probe.test-helpers.js";
import { encodeFrame, type PipedChild } from "./probe.js";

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
  return { deps: { write: (l) => lines.push(l), spawn, probe, now: () => clock, sleep, thermal: () => Promise.resolve("No thermal warning level has been recorded") }, lines, spawned };
}

const Row = z.record(z.string(), z.unknown());

async function run(h: Pick<Harness, "deps" | "lines">, args: string[]): Promise<Record<string, unknown>> {
  const program = new Command("t").exitOverride();
  addRigCommands(program, h.deps);
  await program.parseAsync(["rig", "capture-cost", "--repeat", "1", ...args], { from: "user" });
  return Row.parse(JSON.parse(h.lines.find((l) => l.includes('"repeat"'))!));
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

describe("rig capture-cost, clocks and thermal state", () => {
  it("runs audio-probe clocks beside ffmpeg and names the clock from its pairs when no --clocks file is given", async () => {
    const h = harness(cameraScript(SPAWN_ABS_S));
    const probes = fakeProbeSpawner({ sleptNs: BigInt(SLEPT_S) * S });
    h.deps.spawnProbe = probes.spawn;

    const report = await run(h, ["--route", "ffmpeg-cam", "--device", "Test Camera", "--probe", "/opt/probe/audio-probe"]);

    expect(probes.spawned.map((p) => p.args)).toEqual([["clocks"]]);
    expect(report.clock).toEqual({ verdict: "host-absolute", lagMs: 40 });
  });

  it("keeps the run and reports the clock as unknown when the clocks run fails", async () => {
    const h = harness(cameraScript(SPAWN_ABS_S));
    h.deps.spawnProbe = () => failingChild();

    const report = await run(h, ["--route", "ffmpeg-cam", "--device", "Test Camera", "--probe", "/opt/probe/missing"]);

    expect(report.clock).toEqual({ verdict: "unknown" });
    expect(h.lines).toContainEqual(expect.stringMatching(/^clock verdict unknown: /));
  });

  it("records pmset -g therm before the first repeat and after the last, in the output lines and the report", async () => {
    const h = harness([]);
    const readings = ["before: no warning", "after: CPU_Speed_Limit = 80"];
    h.deps.thermal = () => Promise.resolve(readings.shift()!);
    const out = join(mkdtempSync(join(tmpdir(), "capture-cost-")), "report.json");

    await run(h, ["--route", "sox-mic", "--device", "Test Mic", "--out", out]);

    expect(JSON.parse(h.lines[0]!)).toEqual({ thermal: "before", pmset: "before: no warning" });
    expect(JSON.parse(h.lines.at(-2)!)).toEqual({ thermal: "after", pmset: "after: CPU_Speed_Limit = 80" });
    expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({ thermal: { before: "before: no warning", after: "after: CPU_Speed_Limit = 80" } });
  });
});

/** A probe child whose spawn fails, as when the binary is missing. */
function failingChild(): PipedChild {
  const stdout = new PassThrough();
  setImmediate(() => stdout.end());
  return { pid: undefined, stdin: new PassThrough(), stdout, stderr: new PassThrough(), done: Promise.reject(new Error("spawn ENOENT")), kill: () => undefined };
}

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
  it("refuses a probe route without --probe, and a child route without --device, before spawning anything", async () => {
    const h = harness([]);

    await expect(run(h, ["--route", "probe-vp"])).rejects.toThrow(/route probe-vp needs --probe/);
    await expect(run(h, ["--route", "sox-mic"])).rejects.toThrow(/route sox-mic needs --device/);
    expect(h.spawned).toEqual([]);
  });

  it("refuses an unknown route and lists the known ones", async () => {
    await expect(run(harness([]), ["--route", "webcam", "--device", "x"])).rejects.toThrow(/unknown route webcam; known: sox-mic, ffmpeg-cam, probe-bypass, probe-vp, aec3/);
  });
});

const MS = 1_000_000n;
const CALLBACK = 480;
const HOST_ABS0 = BigInt(SPAWN_ABS_S) * S;

/** A rule file whose warm-up is shorter than a fake probe run, so its callbacks count. */
function quickRule(): string {
  const path = join(mkdtempSync(join(tmpdir(), "capture-cost-")), "capture.json");
  const rule = { seconds: 60, repeat: 1, dropFirstSeconds: 0, sampleIntervalMs: 500, clockToleranceMs: 250, soxMic: { sampleRate: 48000 },
    ffmpegCam: { captureSize: "1280x720", captureFps: 30, scaleTo: "320x180", fps: 10 }, probe: { ducking: "min", buffer: 512, clockPairs: 10 } };
  writeFileSync(path, JSON.stringify(rule));
  return path;
}

const fixedResources: NonNullable<CaptureCostDeps["probe"]> = () => ({
  now: () => process.hrtime.bigint(),
  cpuUsage: () => ({ user: 0, system: 0 }),
  rssBytes: () => 20 * 2 ** 20,
  children: () => Promise.resolve({ cpu: 5, rssBytes: 10 * 2 ** 20 }),
});

/** Deps for the fake probe, which emits as fast as the event loop turns; each run lasts 50 ms of real time. */
function probeDeps(extra: Partial<CaptureCostDeps> = {}): { deps: CaptureCostDeps; lines: string[]; probes: ReturnType<typeof fakeProbeSpawner> } {
  const lines: string[] = [];
  const probes = fakeProbeSpawner({ buffer: CALLBACK, sleptNs: BigInt(SLEPT_S) * S });
  const sleep = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50));
  return { deps: { write: (l) => lines.push(l), spawnProbe: probes.spawn, probe: fixedResources, sleep, thermal: () => Promise.resolve("ok"), ...extra }, lines, probes };
}

/** A fake AEC3 engine that counts calls and passes the capture through. */
function countingEngine(): { engine: Aec3Engine; calls: Record<"analyze" | "process" | "free", number> } {
  const calls = { analyze: 0, process: 0, free: 0 };
  const engine: Aec3Engine = {
    analyze: () => void calls.analyze++,
    processSize: (data) => data[0]!.length,
    process: (out, data) => {
      calls.process++;
      out[0]!.set(data[0]!);
    },
    free: () => void calls.free++,
  };
  return { engine, calls };
}

describe("rig capture-cost, probe routes", () => {
  it("runs the probe in bypass or with voice processing at the rule's ducking and buffer, and quits it after the run", async () => {
    const bypass = probeDeps();
    const vp = probeDeps();

    const report = await run(bypass, ["--route", "probe-bypass", "--probe", "/opt/probe/audio-probe", "--rule", quickRule()]);
    await run(vp, ["--route", "probe-vp", "--probe", "/opt/probe/audio-probe", "--rule", quickRule()]);

    expect(bypass.probes.spawned[0]!.args).toEqual(["run", "--vp", "bypass", "--ducking", "min", "--buffer", "512"]);
    expect(vp.probes.spawned[0]!.args).toEqual(["run", "--vp", "on", "--ducking", "min", "--buffer", "512"]);
    expect(bypass.probes.spawned[0]!.received.map((f) => f.typeByte)).toEqual(["Q"]);
    expect(report).toMatchObject({ route: "probe-bypass", unit: "callback", framesPerCallbackP50: CALLBACK, droppedSamples: 0, cpuP50: 5, rssMb: 30 });
    expect(report.count).toEqual(expect.any(Number));
    expect(report.count as number).toBeGreaterThan(0);
  });

  it("runs AEC3 in Node on the bypass mic and render, reporting ms per 10 ms frame, and frees it", async () => {
    const { engine, calls } = countingEngine();
    const h = probeDeps({ aec3Factory: () => Promise.resolve(engine) });

    const report = await run(h, ["--route", "aec3", "--probe", "/opt/probe/audio-probe", "--rule", quickRule()]);

    expect(h.probes.spawned[0]!.args).toEqual(expect.arrayContaining(["--vp", "bypass"]));
    expect(calls.process).toBeGreaterThan(0);
    expect(calls.free).toBe(1);
    expect(report.aec3).toMatchObject({ frames: calls.process, underflows: 0, msPerFrameP50: expect.any(Number) });
  });

  it("names the probe's mHostTime clock host-absolute from its own clk pairs, and counts index gaps as dropped samples", async () => {
    const h = scriptedProbe([0, 1, 2, 4, 5, 6]);

    const report = await run(h, ["--route", "probe-bypass", "--probe", "/opt/probe/audio-probe", "--rule", quickRule()]);

    expect(report).toMatchObject({ count: 6, droppedSamples: CALLBACK, sourceIntervalP50Ms: 10, firstDataMs: 3 });
    expect(report.clock).toEqual({ verdict: "host-absolute", lagMs: 3 });
  });
});

/**
 * A probe that sends one clk pair, then a mic callback for each listed callback number, each reaching Node 3 ms after
 * its mHostTime; this host has slept an hour, so hrtime (continuous) runs 3600 s ahead of mHostTime (absolute).
 */
function scriptedProbe(callbacks: readonly number[]): { deps: CaptureCostDeps; lines: string[] } {
  let clock = SPAWN_CONT_NS;
  const lines: string[] = [];
  const child = { pid: 4343, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), done: Promise.resolve<number | null>(0), kill: () => undefined };
  let exit: (code: number | null) => void = () => undefined;
  child.done = new Promise((resolve) => (exit = resolve));
  child.stdin.on("data", () => {
    child.stdout.end();
    exit(0);
  });
  const sleep = async (): Promise<void> => {
    child.stdout.write(encodeFrame("k", { abs: String(HOST_ABS0), cont: String(HOST_ABS0 + BigInt(SLEPT_S) * S), src: "timer" }));
    for (const k of callbacks) {
      const hostAbs = HOST_ABS0 + BigInt(k) * 10n * MS;
      clock = hostAbs + BigInt(SLEPT_S) * S + 3n * MS;
      child.stdout.write(encodeFrame("c", { hostAbs: String(hostAbs), idx: k * CALLBACK, n: CALLBACK, status: 0, tsFlags: 7 }, new Float32Array(CALLBACK)));
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const deps: CaptureCostDeps = { write: (l) => lines.push(l), spawnProbe: () => child, probe: fixedResources, now: () => clock, sleep, thermal: () => Promise.resolve("ok") };
  return { deps, lines };
}
