import type { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { processProbe, resourceSampler, startSampling, type ResourceProbe } from "../bench/resources.js";
import { percentile } from "../replay/score.js";
import type { Aec3Factory } from "./aec3.js";
import type { PipedSpawner } from "./probe.js";

/** A capture process; the real one wraps `child_process.spawn`, tests pass a fake that emits at known times. */
export interface CaptureChild {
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
  /** Tests pass fakes for these; unset, the real spawners, process probe, hrtime, timer, AEC3 and `pmset -g therm`. */
  spawn?: CaptureSpawner;
  spawnProbe?: PipedSpawner;
  aec3Factory?: Aec3Factory;
  probe?: (childPids: () => readonly number[]) => ResourceProbe;
  now?: () => bigint;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  thermal?: () => Promise<string>;
}

const sleep = (ms: number, signal: AbortSignal): Promise<void> => delay(ms, undefined, { signal }).catch(() => undefined);

/**
 * Starts a capture process under the resource sampler and lets it run for `seconds`. `ran` is false when the process
 * ended first. The last reading is taken while the process still runs, so it carries the child's CPU.
 */
export async function sampledRun<T extends { pid: number | undefined; exited: Promise<unknown> }>(
  deps: CaptureCostDeps,
  timing: { sampleIntervalMs: number; seconds: number },
  start: () => T,
): Promise<{ started: T; ran: boolean; notes: ResourceNotes }> {
  const pids: number[] = [];
  const stopSampling = startSampling(resourceSampler((deps.probe ?? processProbe)(() => pids)), timing.sampleIntervalMs);
  const timer = new AbortController();
  try {
    const started = start();
    if (started.pid !== undefined) pids.push(started.pid);
    const ran = await Promise.race([(deps.sleep ?? sleep)(timing.seconds * 1000, timer.signal).then(() => true), started.exited.then(() => false)]);
    timer.abort();
    return { started, ran, notes: await stopSampling() };
  } finally {
    if (!timer.signal.aborted) {
      timer.abort();
      await stopSampling();
    }
  }
}

const NsValue = z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()]).transform((v) => BigInt(v));
/** One `clk` body from the audio probe: `mach_absolute_time` and `mach_continuous_time` in ns, read back to back. */
export const ClockPair = z.object({ abs: NsValue, cont: NsValue });
export type ClockPair = z.infer<typeof ClockPair>;

/** A source timestamp in seconds on its own clock, and the hrtime at which Node saw it. */
export interface Stamp {
  arrivalNs: bigint;
  sourceS: number;
}

export type ResourceNotes = readonly { host_ns: string; attrs?: Record<string, unknown> }[];

const median = (values: readonly number[]): number => percentile(values, 0.5) ?? Number.NaN;
export const round = (value: number | undefined, places = 3): number | null => (value === undefined || Number.isNaN(value) ? null : Number(value.toFixed(places)));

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
export function clockVerdict(stamps: readonly Stamp[], pairs: readonly ClockPair[], toleranceMs: number): ClockVerdict {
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

/** Intervals in ms between consecutive times given in ns. */
export const intervalsMs = (timesNs: readonly bigint[]): number[] => timesNs.slice(1).map((ns, i) => Number(ns - timesNs[i]!) / 1e6);

export function cadence(arrivalsNs: readonly bigint[]): { perSecond: number | null; intervalP50Ms: number | null; intervalP99Ms: number | null } {
  const intervals = intervalsMs(arrivalsNs);
  const spanS = intervals.reduce((a, b) => a + b, 0) / 1000;
  return {
    perSecond: spanS > 0 ? round(intervals.length / spanS) : null,
    intervalP50Ms: round(percentile(intervals, 0.5)),
    intervalP99Ms: round(percentile(intervals, 0.99)),
  };
}

/** CPU % and peak RSS of this process plus its children, from the sampler's notes taken at or after `fromNs`. */
export function resources(notes: ResourceNotes, fromNs: bigint): { cpuP50: number | null; cpuP95: number | null; rssMb: number | null } {
  const kept = notes.filter((n) => BigInt(n.host_ns) >= fromNs).map((n) => n.attrs ?? {});
  const num = (v: unknown): number => (typeof v === "number" ? v : 0);
  const cpu = kept.map((a) => num(a.cpu) + num(a.child_cpu));
  const rss = kept.map((a) => (num(a.rss) + num(a.child_rss)) / 2 ** 20);
  return { cpuP50: round(percentile(cpu, 0.5), 1), cpuP95: round(percentile(cpu, 0.95), 1), rssMb: rss.length === 0 ? null : round(Math.max(...rss), 1) };
}
