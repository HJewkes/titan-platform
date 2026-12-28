import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Command } from "commander";
import { z } from "zod";
import { readRule } from "../bench/rules.js";
import { PACKAGE_DIR } from "../paths.js";
import { cadence, ClockPair, clockVerdict, resources, round, sampledRun, type CaptureChild, type CaptureCostDeps, type ResourceNotes, type Stamp } from "./capture-cost-metrics.js";
import { measureProbe, PROBE_ROUTES, probeClocks, probeMetrics, ProbeRule, type ProbeRoute } from "./capture-cost-probe.js";
import { spawnPiped } from "./devices.js";

export type { CaptureCostDeps } from "./capture-cost-metrics.js";

const Size = z.string().regex(/^\d+x\d+$/, "a size is WxH");

const CaptureRule = z.object({
  seconds: z.number().positive(),
  repeat: z.number().int().positive(),
  dropFirstSeconds: z.number().nonnegative(),
  sampleIntervalMs: z.number().int().positive(),
  clockToleranceMs: z.number().positive(),
  soxMic: z.object({ sampleRate: z.number().int().positive() }),
  ffmpegCam: z.object({ captureSize: Size, captureFps: z.number().positive(), scaleTo: Size, fps: z.number().positive() }),
  probe: ProbeRule,
});
type CaptureRule = z.infer<typeof CaptureRule>;

const CHILD_ROUTES = ["sox-mic", "ffmpeg-cam"] as const;
type ChildRoute = (typeof CHILD_ROUTES)[number];
const ROUTES = [...CHILD_ROUTES, ...PROBE_ROUTES] as const;
type Route = (typeof ROUTES)[number];

const spawnCapture = (command: string, args: readonly string[]): CaptureChild => {
  const child = spawn(command, [...args], { stdio: ["ignore", "pipe", "pipe"] });
  const done = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    // 'exit' can fire with stderr still unread, and the error message quotes its tail.
    child.once("close", (code) => resolve(code));
  });
  return { pid: child.pid, stdout: child.stdout, stderr: child.stderr, done, stop: () => child.kill("SIGTERM") };
};

/** What one run observed: arrival times only, never the bytes themselves. */
interface Observed {
  spawnNs: bigint;
  arrivalsNs: bigint[];
  bytes: number;
  stamps: Stamp[];
  stderrTail: string[];
}

const SHOWINFO = /\bn:\s*\d+\s+pts:\s*-?\d+\s+pts_time:\s*(-?[\d.]+)/;
const STDERR_TAIL = 5;

function parseSize(size: string): { width: number; height: number } {
  const [width, height] = size.split("x").map(Number);
  return { width: width!, height: height! };
}

function routeArgs(route: ChildRoute, opts: CaptureOptions & { device: string }, rule: CaptureRule): { command: string; args: string[]; frameBytes?: number } {
  if (route === "sox-mic") {
    const rate = String(rule.soxMic.sampleRate);
    return { command: "sox", args: ["-q", "-t", "coreaudio", opts.device, "-r", rate, "-c", "1", "-b", "16", "-e", "signed-integer", "-t", "raw", "-"] };
  }
  const out = parseSize(rule.ffmpegCam.scaleTo);
  // showinfo sits before fps so it sees every camera frame: its pts gaps are the source's drops.
  const filters = `showinfo,fps=${opts.fps ?? rule.ffmpegCam.fps},scale=${out.width}:${out.height},format=gray`;
  const input = ["-f", "avfoundation", "-framerate", String(rule.ffmpegCam.captureFps), "-video_size", opts.size ?? rule.ffmpegCam.captureSize, "-i", `${opts.device}:none`];
  return { command: "ffmpeg", args: ["-hide_banner", "-nostats", ...input, "-copyts", "-vf", filters, "-f", "rawvideo", "-"], frameBytes: out.width * out.height };
}

/** Counts bytes and stamps arrivals; a frame arrives when the byte count crosses its end, however the pipe splits it. */
function observe(child: CaptureChild, now: () => bigint, spawnNs: bigint, frameBytes: number | undefined): Observed {
  const seen: Observed = { spawnNs, arrivalsNs: [], bytes: 0, stamps: [], stderrTail: [] };
  child.stdout.on("data", (chunk: Buffer) => {
    const at = now();
    const before = seen.bytes;
    seen.bytes += chunk.length;
    const completed = frameBytes === undefined ? 1 : Math.floor(seen.bytes / frameBytes) - Math.floor(before / frameBytes);
    for (let i = 0; i < completed; i++) seen.arrivalsNs.push(at);
  });
  let partial = "";
  child.stderr.on("data", (chunk: Buffer) => {
    const at = now();
    const lines = (partial + chunk.toString("utf8")).split("\n");
    partial = lines.pop() ?? "";
    for (const line of lines) stderrLine(seen, line, at);
  });
  return seen;
}

function stderrLine(seen: Observed, line: string, at: bigint): void {
  const match = SHOWINFO.exec(line);
  if (match) seen.stamps.push({ arrivalNs: at, sourceS: Number(match[1]) });
  else if (line.trim() !== "") seen.stderrTail = [...seen.stderrTail, line].slice(-STDERR_TAIL);
}

/** Frames missing between consecutive source timestamps, at the camera's nominal rate. */
function droppedFrames(stamps: readonly Stamp[], captureFps: number): number {
  const expectedS = 1 / captureFps;
  return stamps.slice(1).reduce((sum, s, i) => sum + Math.max(0, Math.round((s.sourceS - stamps[i]!.sourceS) / expectedS) - 1), 0);
}

interface CaptureOptions {
  route: string;
  device?: string;
  probe?: string;
  size?: string;
  fps?: number;
  seconds?: number;
  repeat?: number;
  clocks?: string;
  rule?: string;
  out?: string;
}

interface Measured {
  seen: Observed;
  notes: ResourceNotes;
}

async function measureOnce(route: ChildRoute, opts: CaptureOptions & { device: string }, rule: CaptureRule, deps: CaptureCostDeps): Promise<Measured> {
  const now = deps.now ?? (() => process.hrtime.bigint());
  const { command, args, frameBytes } = routeArgs(route, opts, rule);
  const timing = { sampleIntervalMs: rule.sampleIntervalMs, seconds: opts.seconds ?? rule.seconds };
  const { started, ran, notes } = await sampledRun(deps, timing, () => {
    const spawnNs = now();
    const child = (deps.spawn ?? spawnCapture)(command, args);
    return { pid: child.pid, child, seen: observe(child, now, spawnNs, frameBytes), exited: child.done };
  });
  const { child, seen } = started;
  if (!ran) throw new Error(`${command} exited with code ${String(await child.done)} before the run ended: ${seen.stderrTail.join(" | ") || "no stderr"}`);
  child.stop();
  await child.done;
  return { seen, notes };
}

function metrics(route: ChildRoute, { seen, notes }: Measured, rule: CaptureRule, pairs: readonly ClockPair[]): Record<string, unknown> {
  const fromNs = seen.spawnNs + BigInt(Math.round(rule.dropFirstSeconds * 1e9));
  const steady = seen.arrivalsNs.filter((ns) => ns >= fromNs);
  const stamps = seen.stamps.filter((s) => s.arrivalNs >= fromNs);
  const first = seen.arrivalsNs[0];
  return {
    route,
    unit: route === "sox-mic" ? "chunk" : "frame",
    firstDataMs: first === undefined ? null : round(Number(first - seen.spawnNs) / 1e6),
    count: steady.length,
    ...cadence(steady),
    ...(route === "ffmpeg-cam" ? { dropped: droppedFrames(stamps, rule.ffmpegCam.captureFps) } : {}),
    ...resources(notes, fromNs),
    clock: route === "sox-mic" ? { verdict: "arrival-only" } : clockVerdict(stamps, pairs, rule.clockToleranceMs),
  };
}

function routeOf(name: string): Route {
  const route = ROUTES.find((r) => r === name);
  if (!route) throw new Error(`unknown route ${name}; known: ${ROUTES.join(", ")}`);
  return route;
}

const isProbeRoute = (route: Route): route is ProbeRoute => PROBE_ROUTES.some((r) => r === route);

const readClocks = (path: string): ClockPair[] =>
  readFileSync(path, "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => ClockPair.parse(JSON.parse(l)));

/**
 * Clock pairs for the verdict: `--clocks` wins; otherwise ffmpeg gets a one-shot `audio-probe clocks` run beside it,
 * and probe routes use the clk lines of their own run. A failed clocks run leaves the verdict unknown, not the run lost.
 */
function clockPairs(route: Route, opts: CaptureOptions, rule: CaptureRule, deps: CaptureCostDeps): Promise<ClockPair[]> {
  if (opts.clocks) return Promise.resolve(readClocks(opts.clocks));
  if (route !== "ffmpeg-cam" || !opts.probe) return Promise.resolve([]);
  return probeClocks(deps.spawnProbe ?? spawnPiped, opts.probe, rule.probe.clockPairs).catch((error: unknown) => {
    deps.write(`clock verdict unknown: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  });
}

async function readText(command: string, args: readonly string[]): Promise<string> {
  const child = spawnCapture(command, args);
  const out: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
  child.stderr.resume();
  const code = await child.done;
  if (code !== 0) throw new Error(`${command} exited ${String(code)}`);
  return Buffer.concat(out).toString("utf8");
}

/** `pmset -g therm` as text; a host without it records why instead of failing the run. */
async function thermal(deps: CaptureCostDeps): Promise<string> {
  try {
    return (await (deps.thermal ?? (() => readText("pmset", ["-g", "therm"])))()).trim();
  } catch (error) {
    return `unavailable: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** The device a child route opens, or the probe binary a probe route runs. */
function sourceOf(route: Route, opts: CaptureOptions): string {
  const source = isProbeRoute(route) ? opts.probe : opts.device;
  if (!source) throw new Error(isProbeRoute(route) ? `route ${route} needs --probe <path to the audio probe binary>` : `route ${route} needs --device <name>`);
  return source;
}

async function measureRepeat(route: Route, source: string, ctx: { opts: CaptureOptions; rule: CaptureRule; deps: CaptureCostDeps; pairs: Promise<ClockPair[]> }): Promise<Record<string, unknown>> {
  const { opts, rule, deps } = ctx;
  if (!isProbeRoute(route)) return metrics(route, await measureOnce(route, { ...opts, device: source }, rule, deps), rule, await ctx.pairs);
  const run = { probePath: source, seconds: opts.seconds ?? rule.seconds, sampleIntervalMs: rule.sampleIntervalMs, rule: rule.probe };
  return probeMetrics(route, await measureProbe(route, run, deps), rule, await ctx.pairs);
}

async function captureCostAction(opts: CaptureOptions, deps: CaptureCostDeps): Promise<void> {
  const route = routeOf(opts.route);
  const rule = readRule(opts.rule ?? join(PACKAGE_DIR, "rig", "capture.json"), CaptureRule);
  const source = sourceOf(route, opts);
  const before = await thermal(deps);
  deps.write(JSON.stringify({ thermal: "before", pmset: before }));
  const ctx = { opts, rule, deps, pairs: clockPairs(route, opts, rule, deps) };
  const repeats: Record<string, unknown>[] = [];
  for (let i = 0; i < (opts.repeat ?? rule.repeat); i++) {
    const row = { repeat: i + 1, ...(await measureRepeat(route, source, ctx)) };
    repeats.push(row);
    deps.write(JSON.stringify(row));
  }
  const after = await thermal(deps);
  deps.write(JSON.stringify({ thermal: "after", pmset: after }));
  if (!opts.out) return;
  await mkdir(dirname(opts.out), { recursive: true });
  await writeFile(opts.out, `${JSON.stringify({ route, size: opts.size ?? null, fps: opts.fps ?? null, thermal: { before, after }, repeats }, null, 2)}\n`);
  deps.write(`wrote ${opts.out}`);
}

const positive = (value: string): number => {
  const n = Number(value);
  if (!(n > 0)) throw new Error(`expected a positive number, not ${value}`);
  return n;
};

/** `rig capture-cost`: CPU, RSS, cadence and timestamp source of one capture route; frames are counted, never kept. */
export function addCaptureCostCommand(rig: Command, deps: CaptureCostDeps): void {
  rig
    .command("capture-cost")
    .description("Measure what one mic or camera capture route costs: CPU, RSS, cadence, drops, first data and its timestamp clock")
    .requiredOption("--route <route>", `one of ${ROUTES.join(", ")}`)
    .option("--device <name>", "capture device name as sox or ffmpeg avfoundation lists it (sox-mic, ffmpeg-cam)")
    .option("--probe <path>", "the audio probe binary: runs the probe routes, and a one-shot clocks run beside ffmpeg")
    .option("--size <WxH>", "camera capture size (default: the rule file's)")
    .option("--fps <n>", "camera frames per second delivered to Node (default: the rule file's)", positive)
    .option("--seconds <n>", "length of each run (default: the rule file's)", positive)
    .option("--repeat <n>", "runs per route (default: the rule file's)", positive)
    .option("--clocks <file>", "JSON lines of probe clk pairs {abs, cont} in ns, overriding the probe's own")
    .option("--rule <file>", "rule file (default: the product's rig/capture.json)")
    .option("--out <file>", "JSON report to write")
    .action((opts: CaptureOptions) => captureCostAction(opts, deps));
}
