import { z } from "zod";
import { percentile } from "../replay/score.js";
import { aec3 } from "./aec3.js";
import { cadence, clockVerdict, intervalsMs, resources, round, sampledRun, type CaptureCostDeps, type ClockPair, type ResourceNotes, type Stamp } from "./capture-cost-metrics.js";
import { spawnPiped } from "./devices.js";
import { startProbe, type PipedSpawner, type ProbeClient, type UpFrame } from "./probe.js";

export const ProbeRule = z.object({
  ducking: z.enum(["min", "mid", "max"]),
  buffer: z.number().int().positive(),
  /** How many clk lines a one-shot `audio-probe clocks` run is read for; the probe prints 10 and exits. */
  clockPairs: z.number().int().positive(),
});
type ProbeRule = z.infer<typeof ProbeRule>;

export const PROBE_ROUTES = ["probe-bypass", "probe-vp", "aec3"] as const;
export type ProbeRoute = (typeof PROBE_ROUTES)[number];

/** `aec3` runs the probe in bypass and cleans its raw mic in this process, so its cost is Node plus the probe. */
export const probeRouteArgs = (route: ProbeRoute, rule: ProbeRule): string[] =>
  ["run", "--vp", route === "probe-vp" ? "on" : "bypass", "--ducking", rule.ducking, "--buffer", String(rule.buffer)];

/** One mic callback as the probe reported it; the PCM itself is dropped on arrival. */
interface Callback extends Stamp {
  idx: number;
  n: number;
}

interface ProbeObserved {
  spawnNs: bigint;
  callbacks: Callback[];
  pairs: ClockPair[];
}

type Canceller = Awaited<ReturnType<typeof aec3>>;

interface ProbeMeasured {
  seen: ProbeObserved;
  notes: ResourceNotes;
  canceller?: { msPerFrame: ReturnType<Canceller["msPerFrame"]>; underflows: number };
}

const toPair = (header: { abs: string; cont: string }): ClockPair => ({ abs: BigInt(header.abs), cont: BigInt(header.cont) });

function onFrame(frame: UpFrame, seen: ProbeObserved, at: bigint, canceller: Canceller | undefined): void {
  if (frame.type === "cap") {
    const { hostAbs, idx, n } = frame.header;
    seen.callbacks.push({ arrivalNs: at, sourceS: Number(BigInt(hostAbs)) / 1e9, idx, n });
    canceller?.capture(frame.pcm);
  } else if (frame.type === "ren") canceller?.render(frame.pcm);
  else if (frame.type === "clk") seen.pairs.push(toPair(frame.header));
}

async function pump(client: ProbeClient, seen: ProbeObserved, now: () => bigint, canceller: Canceller | undefined): Promise<void> {
  for await (const frame of client.frames) onFrame(frame, seen, now(), canceller);
}

interface ProbeRun {
  probePath: string;
  seconds: number;
  sampleIntervalMs: number;
  rule: ProbeRule;
}

/** Runs the probe for one repeat, counting mic callbacks and keeping its clk pairs; with `aec3`, AEC3 runs in Node. */
export async function measureProbe(route: ProbeRoute, run: ProbeRun, deps: CaptureCostDeps): Promise<ProbeMeasured> {
  const now = deps.now ?? (() => process.hrtime.bigint());
  const canceller = route === "aec3" ? await aec3({ factory: deps.aec3Factory }) : undefined;
  const seen: ProbeObserved = { spawnNs: 0n, callbacks: [], pairs: [] };
  let client: ProbeClient | undefined;
  let pumping: Promise<void> = Promise.resolve();
  try {
    const { ran, notes } = await sampledRun(deps, run, () => {
      seen.spawnNs = now();
      client = startProbe(deps.spawnProbe ?? spawnPiped, run.probePath, probeRouteArgs(route, run.rule));
      pumping = pump(client, seen, now, canceller);
      return { pid: client.pid, exited: pumping };
    });
    if (!ran) throw new Error(`the probe exited before the run ended: ${client?.stderrTail().join(" | ") || "no stderr"}`);
    return { seen, notes, ...(canceller ? { canceller: { msPerFrame: canceller.msPerFrame(), underflows: canceller.stats().underflows } } : {}) };
  } finally {
    await client?.close();
    await pumping.catch(() => undefined);
    canceller?.free();
  }
}

/** Samples missing from the capture index sequence: each gap is dropped records. */
function droppedSamples(callbacks: readonly Callback[]): number {
  return callbacks.slice(1).reduce((sum, c, i) => sum + Math.max(0, c.idx - (callbacks[i]!.idx + callbacks[i]!.n)), 0);
}

function aec3Metrics(stats: NonNullable<ProbeMeasured["canceller"]>): Record<string, unknown> {
  const { n, p50, p95 } = stats.msPerFrame;
  // A 10 ms frame that takes p50 ms of one core costs p50 / 10 of it.
  return { frames: n, msPerFrameP50: round(p50), msPerFrameP95: round(p95), corePercentP50: round(p50 === undefined ? undefined : p50 * 10, 1), underflows: stats.underflows };
}

/** Section 1.6 metrics of one probe repeat; the clock verdict uses the run's own clk pairs unless `--clocks` overrides them. */
export function probeMetrics(route: ProbeRoute, measured: ProbeMeasured, timing: { dropFirstSeconds: number; clockToleranceMs: number }, override: readonly ClockPair[]): Record<string, unknown> {
  const { seen, notes } = measured;
  const fromNs = seen.spawnNs + BigInt(Math.round(timing.dropFirstSeconds * 1e9));
  const steady = seen.callbacks.filter((c) => c.arrivalNs >= fromNs);
  const sourceIntervals = intervalsMs(steady.map((c) => BigInt(Math.round(c.sourceS * 1e9))));
  const first = seen.callbacks[0];
  return {
    route,
    unit: "callback",
    firstDataMs: first === undefined ? null : round(Number(first.arrivalNs - seen.spawnNs) / 1e6),
    count: steady.length,
    ...cadence(steady.map((c) => c.arrivalNs)),
    framesPerCallbackP50: round(percentile(steady.map((c) => c.n), 0.5)),
    sourceIntervalP50Ms: round(percentile(sourceIntervals, 0.5)),
    sourceIntervalP99Ms: round(percentile(sourceIntervals, 0.99)),
    droppedSamples: droppedSamples(steady),
    ...resources(notes, fromNs),
    clock: clockVerdict(steady, override.length > 0 ? override : seen.pairs, timing.clockToleranceMs),
    ...(measured.canceller ? { aec3: aec3Metrics(measured.canceller) } : {}),
  };
}

/** A one-shot `audio-probe clocks` run: its clk pairs, read until it exits or `count` have arrived. */
export async function probeClocks(spawner: PipedSpawner, probePath: string, count: number): Promise<ClockPair[]> {
  const client = startProbe(spawner, probePath, ["clocks"]);
  const pairs: ClockPair[] = [];
  try {
    for await (const frame of client.frames) {
      if (frame.type === "clk") pairs.push(toPair(frame.header));
      if (pairs.length >= count) break;
    }
  } finally {
    await client.close();
  }
  if (pairs.length === 0) throw new Error(`audio-probe clocks printed no clk lines: ${client.stderrTail().join(" | ") || "no stderr"}`);
  return pairs;
}
