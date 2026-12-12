import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import type { Command } from "commander";
import { z } from "zod";
import { processProbe, resourceSampler, startSampling, type ResourceProbe } from "../bench/resources.js";
import { readRule } from "../bench/rules.js";
import { PACKAGE_DIR } from "../paths.js";
import { percentile } from "../replay/score.js";

const Size = z.string().regex(/^\d+x\d+$/, "a size is WxH");

const CaptureRule = z.object({
  seconds: z.number().positive(),
  repeat: z.number().int().positive(),
  dropFirstSeconds: z.number().nonnegative(),
  sampleIntervalMs: z.number().int().positive(),
  clockToleranceMs: z.number().positive(),
  soxMic: z.object({ sampleRate: z.number().int().positive() }),
  ffmpegCam: z.object({ captureSize: Size, captureFps: z.number().positive(), scaleTo: Size, fps: z.number().positive() }),
});
type CaptureRule = z.infer<typeof CaptureRule>;

const NsValue = z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()]).transform((v) => BigInt(v));
/** One `clk` body from the audio probe: `mach_absolute_time` and `mach_continuous_time` in ns, read back to back. */
const ClockPair = z.object({ abs: NsValue, cont: NsValue });
type ClockPair = z.infer<typeof ClockPair>;

const BUILT_ROUTES = ["sox-mic", "ffmpeg-cam"] as const;
type Route = (typeof BUILT_ROUTES)[number];
const PENDING_ROUTES: Readonly<Record<string, string>> = {
  "probe-bypass": "the audio probe client (PX-12 slice A3)",
  "probe-vp": "the audio probe client (PX-12 slice A3)",
  aec3: "the AEC3 adapter (PX-12 slice A2) and the audio probe client (slice A3)",
};

/** A capture process; the real one wraps `child_process.spawn`, tests pass a fake that emits at known times. */
interface CaptureChild {
  pid: number | undefined;
  stdout: Readable;
  stderr: Readable;
  /** Settles when the process exits; rejects when it could not start. */
  done: Promise<number | null>;
  stop: () => void;
}
type CaptureSpawner = (command: string, args: readonly string[]) => CaptureChild;

export interface CaptureCostDeps {
  write: (line: string) => void;
  /** Tests pass fakes for these; unset, the real spawner, process probe, hrtime and timer. */
  spawn?: CaptureSpawner;
  probe?: (childPids: () => readonly number[]) => ResourceProbe;
  now?: () => bigint;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const spawnCapture: CaptureSpawner = (command, args) => {
  const child = spawn(command, [...args], { stdio: ["ignore", "pipe", "pipe"] });
  const done = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code));
  });
  return { pid: child.pid, stdout: child.stdout, stderr: child.stderr, done, stop: () => child.kill("SIGTERM") };
};

const sleep = (ms: number, signal: AbortSignal): Promise<void> => delay(ms, undefined, { signal }).catch(() => undefined);

interface Stamp {
  arrivalNs: bigint;
  sourceS: number;
}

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

function routeArgs(route: Route, opts: CaptureOptions, rule: CaptureRule): { command: string; args: string[]; frameBytes?: number } {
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

const median = (values: readonly number[]): number => percentile(values, 0.5) ?? Number.NaN;
const round = (value: number | undefined, places = 3): number | null => (value === undefined || Number.isNaN(value) ? null : Number(value.toFixed(places)));

type ClockVerdict =
  | { verdict: "unknown" | "arrival-only" }
  | { verdict: "host-absolute" | "host-continuous" | "host-ambiguous"; lagMs: number | null }
  | { verdict: "other"; offsetMs: number | null; driftPpm: number | null };

/** Least-squares slope of y on x. */
function slope(xs: readonly number[], ys: readonly number[]): number {
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  const sxx = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
  return sxx === 0 ? Number.NaN : xs.reduce((a, x, i) => a + (x - mx) * (ys[i]! - my), 0) / sxx;
}

/**
 * Names the clock behind source timestamps. Arrival is hrtime, which on macOS is `mach_continuous_time`;
 * the probe's clock pairs give its offset from `mach_absolute_time` (time slept since boot), so a source
 * stamped in either host clock lands within the tolerance of its arrival in that clock and not the other.
 */
function clockVerdict(stamps: readonly Stamp[], pairs: readonly ClockPair[], toleranceMs: number): ClockVerdict {
  if (stamps.length === 0 || pairs.length === 0) return { verdict: "unknown" };
  const sleptNs = median(pairs.map((p) => Number(p.cont - p.abs)));
  const lagContNs = stamps.map((s) => Number(s.arrivalNs) - s.sourceS * 1e9);
  const lagCont = median(lagContNs) / 1e6;
  const lagAbs = lagCont - sleptNs / 1e6;
  const contOk = Math.abs(lagCont) <= toleranceMs;
  const absOk = Math.abs(lagAbs) <= toleranceMs;
  if (absOk && contOk) return { verdict: "host-ambiguous", lagMs: round(lagCont) };
  if (absOk) return { verdict: "host-absolute", lagMs: round(lagAbs) };
  if (contOk) return { verdict: "host-continuous", lagMs: round(lagCont) };
  const driftPpm = slope(stamps.map((s) => s.sourceS), lagContNs.map((ns) => ns / 1e9)) * 1e6;
  return { verdict: "other", offsetMs: round(lagCont), driftPpm: round(driftPpm) };
}

function cadence(arrivalsNs: readonly bigint[]): { perSecond: number | null; intervalP50Ms: number | null; intervalP99Ms: number | null } {
  const intervals = arrivalsNs.slice(1).map((ns, i) => Number(ns - arrivalsNs[i]!) / 1e6);
  const spanS = intervals.reduce((a, b) => a + b, 0) / 1000;
  return {
    perSecond: spanS > 0 ? round(intervals.length / spanS) : null,
    intervalP50Ms: round(percentile(intervals, 0.5)),
    intervalP99Ms: round(percentile(intervals, 0.99)),
  };
}

/** Frames missing between consecutive source timestamps, at the camera's nominal rate. */
function droppedFrames(stamps: readonly Stamp[], captureFps: number): number {
  const expectedS = 1 / captureFps;
  return stamps.slice(1).reduce((sum, s, i) => sum + Math.max(0, Math.round((s.sourceS - stamps[i]!.sourceS) / expectedS) - 1), 0);
}

function resources(notes: readonly { host_ns: string; attrs?: Record<string, unknown> }[], fromNs: bigint): { cpuP50: number | null; cpuP95: number | null; rssMb: number | null } {
  const kept = notes.filter((n) => BigInt(n.host_ns) >= fromNs).map((n) => n.attrs ?? {});
  const num = (v: unknown): number => (typeof v === "number" ? v : 0);
  const cpu = kept.map((a) => num(a.cpu) + num(a.child_cpu));
  const rss = kept.map((a) => (num(a.rss) + num(a.child_rss)) / 2 ** 20);
  return { cpuP50: round(percentile(cpu, 0.5), 1), cpuP95: round(percentile(cpu, 0.95), 1), rssMb: rss.length === 0 ? null : round(Math.max(...rss), 1) };
}

interface CaptureOptions {
  route: string;
  device: string;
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
  notes: readonly { host_ns: string; attrs?: Record<string, unknown> }[];
}

async function measureOnce(route: Route, opts: CaptureOptions, rule: CaptureRule, deps: CaptureCostDeps): Promise<Measured> {
  const now = deps.now ?? (() => process.hrtime.bigint());
  const { command, args, frameBytes } = routeArgs(route, opts, rule);
  const pids: number[] = [];
  const sampler = resourceSampler((deps.probe ?? processProbe)(() => pids));
  const stopSampling = startSampling(sampler, rule.sampleIntervalMs);
  const spawnNs = now();
  const child = (deps.spawn ?? spawnCapture)(command, args);
  if (child.pid !== undefined) pids.push(child.pid);
  const seen = observe(child, now, spawnNs, frameBytes);
  const timer = new AbortController();
  let ran: number | null | "ran";
  let notes: Measured["notes"];
  try {
    ran = await Promise.race([(deps.sleep ?? sleep)((opts.seconds ?? rule.seconds) * 1000, timer.signal).then(() => "ran" as const), child.done]);
  } finally {
    timer.abort();
    // The last reading is taken while the child still runs, so it carries the child's CPU.
    notes = await stopSampling();
  }
  if (ran !== "ran") throw new Error(`${command} exited with code ${String(ran)} before the run ended: ${seen.stderrTail.join(" | ") || "no stderr"}`);
  child.stop();
  await child.done;
  return { seen, notes };
}

function metrics(route: Route, { seen, notes }: Measured, rule: CaptureRule, pairs: readonly ClockPair[]): Record<string, unknown> {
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
  const built = BUILT_ROUTES.find((route) => route === name);
  if (built) return built;
  const needs = PENDING_ROUTES[name];
  if (needs) throw new Error(`route ${name} is not built yet: it needs ${needs}`);
  throw new Error(`unknown route ${name}; known: ${[...BUILT_ROUTES, ...Object.keys(PENDING_ROUTES)].join(", ")}`);
}

const readClocks = (path: string): ClockPair[] =>
  readFileSync(path, "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => ClockPair.parse(JSON.parse(l)));

async function captureCostAction(opts: CaptureOptions, deps: CaptureCostDeps): Promise<void> {
  const route = routeOf(opts.route);
  const rule = readRule(opts.rule ?? join(PACKAGE_DIR, "rig", "capture.json"), CaptureRule);
  const pairs = opts.clocks ? readClocks(opts.clocks) : [];
  const repeats: Record<string, unknown>[] = [];
  for (let i = 0; i < (opts.repeat ?? rule.repeat); i++) {
    const row = { repeat: i + 1, ...metrics(route, await measureOnce(route, opts, rule, deps), rule, pairs) };
    repeats.push(row);
    deps.write(JSON.stringify(row));
  }
  if (!opts.out) return;
  await mkdir(dirname(opts.out), { recursive: true });
  await writeFile(opts.out, `${JSON.stringify({ route, size: opts.size ?? null, fps: opts.fps ?? null, repeats }, null, 2)}\n`);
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
    .requiredOption("--route <route>", `one of ${BUILT_ROUTES.join(", ")} (probe routes land with PX-12 slice A3)`)
    .requiredOption("--device <name>", "capture device name as sox or ffmpeg avfoundation lists it")
    .option("--size <WxH>", "camera capture size (default: the rule file's)")
    .option("--fps <n>", "camera frames per second delivered to Node (default: the rule file's)", positive)
    .option("--seconds <n>", "length of each run (default: the rule file's)", positive)
    .option("--repeat <n>", "runs per route (default: the rule file's)", positive)
    .option("--clocks <file>", "JSON lines of probe clk pairs {abs, cont} in ns; without it the clock verdict is unknown")
    .option("--rule <file>", "rule file (default: the product's rig/capture.json)")
    .option("--out <file>", "JSON report to write")
    .action((opts: CaptureOptions) => captureCostAction(opts, deps));
}
