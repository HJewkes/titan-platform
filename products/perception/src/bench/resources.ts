import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ReplayEvent } from "@titan-design/media-replay";

/** What the sampler reads; the real one is this process, fakes drive tests. */
export interface ResourceProbe {
  /** Monotonic host time in ns, the clock the replay log uses. */
  now: () => bigint;
  /** Cumulative user and system CPU of this process, in µs. */
  cpuUsage: () => { user: number; system: number };
  rssBytes: () => number;
  /** CPU % and RSS of sidecar processes, summed; `undefined` when there are none. */
  children?: () => Promise<{ cpu: number; rssBytes: number } | undefined>;
}

const SAMPLE_INTERVAL_MS = 500;

interface Reading {
  ns: bigint;
  cpuUs: number;
}

/** CPU over the interval as a percentage of one core: CPU µs over wall µs. */
function cpuPercent(previous: Reading, next: Reading): number {
  const wallUs = Number(next.ns - previous.ns) / 1000;
  return wallUs <= 0 ? 0 : ((next.cpuUs - previous.cpuUs) / wallUs) * 100;
}

const note = (ns: bigint, attrs: Record<string, number>): ReplayEvent => ({ kind: "note", clip_t_us: 0, host_ns: ns.toString(), attrs });

interface ResourceSampler {
  /** Takes one reading, CPU measured since the previous one (or since the sampler was made). */
  sample: () => Promise<ReplayEvent>;
  notes: () => readonly ReplayEvent[];
}

export function resourceSampler(probe: ResourceProbe): ResourceSampler {
  const read = (): Reading => {
    const { user, system } = probe.cpuUsage();
    return { ns: probe.now(), cpuUs: user + system };
  };
  let previous = read();
  const taken: ReplayEvent[] = [];
  const sample = async (): Promise<ReplayEvent> => {
    const next = read();
    const child = await probe.children?.();
    const attrs = { cpu: cpuPercent(previous, next), rss: probe.rssBytes(), ...(child ? { child_cpu: child.cpu, child_rss: child.rssBytes } : {}) };
    previous = next;
    const event = note(next.ns, attrs);
    taken.push(event);
    return event;
  };
  return { sample, notes: () => taken };
}

/**
 * Samples on a timer until stopped; stopping takes one last reading so a short run still has one.
 * A reading that fails mid-run (a sidecar already gone) is dropped rather than left unhandled.
 */
export function startSampling(sampler: ResourceSampler, intervalMs = SAMPLE_INTERVAL_MS): () => Promise<readonly ReplayEvent[]> {
  const pending: Promise<unknown>[] = [];
  const timer = setInterval(() => pending.push(sampler.sample().catch(() => undefined)), intervalMs);
  return async () => {
    clearInterval(timer);
    await Promise.all(pending);
    await sampler.sample();
    return sampler.notes();
  };
}

/** The pipeline's cold load, from asking for it to having it. */
export const loadNote = (startNs: bigint, endNs: bigint): ReplayEvent => note(endNs, { load_ms: Number(endNs - startNs) / 1e6 });

/**
 * Files each note under the clip that was replaying when it was taken. A clip's marker is stamped
 * when the clip finishes, so a note belongs to the first marker at or after it; later ones to the last.
 */
export function attachToClips(log: readonly ReplayEvent[], notes: readonly ReplayEvent[]): ReplayEvent[] {
  const markers = log.flatMap((e, i) => (e.kind === "note" && typeof e.attrs?.clip === "string" ? [{ i, ns: BigInt(e.host_ns) }] : []));
  if (markers.length === 0) return [...log];
  const byMarker = new Map<number, ReplayEvent[]>();
  for (const n of notes) {
    const owner = markers.find((m) => m.ns >= BigInt(n.host_ns)) ?? markers.at(-1)!;
    byMarker.set(owner.i, [...(byMarker.get(owner.i) ?? []), n]);
  }
  return log.flatMap((e, i) => [e, ...(byMarker.get(i) ?? [])]);
}

const execFileAsync = promisify(execFile);

/** Runs `ps` with these arguments and resolves with its stdout; tests pass a fake. */
export type RunPs = (args: readonly string[]) => Promise<string>;

const runPs: RunPs = async (args) => (await execFileAsync("ps", [...args])).stdout;

/** `ps -p` exits 1 and prints nothing when none of the pids is alive. */
const noneAlive = (error: unknown): boolean =>
  typeof error === "object" && error !== null && Reflect.get(error, "code") === 1 && String(Reflect.get(error, "stdout") ?? "").trim() === "";

/**
 * Sidecar CPU and RSS through `ps`. Its %cpu is a lifetime average on Linux and a decaying one on
 * macOS, so it describes a run-long child, not a burst inside one interval. A sidecar that exits
 * between listing its pid and `ps` reading it (the last reading runs after dispose) reads as none.
 */
function psChildren(pids: () => readonly number[], run: RunPs): ResourceProbe["children"] {
  return async () => {
    const list = pids();
    if (list.length === 0) return undefined;
    let stdout: string;
    try {
      stdout = await run(["-o", "%cpu=,rss=", "-p", list.join(",")]);
    } catch (error) {
      if (noneAlive(error)) return undefined;
      throw error;
    }
    const rows = stdout.trim().split("\n").filter(Boolean).map((line) => line.trim().split(/\s+/).map(Number));
    return { cpu: rows.reduce((sum, [cpu]) => sum + (cpu ?? 0), 0), rssBytes: rows.reduce((sum, [, kib]) => sum + (kib ?? 0) * 1024, 0) };
  };
}

export function processProbe(childPids?: () => readonly number[], run: RunPs = runPs): ResourceProbe {
  return {
    now: () => process.hrtime.bigint(),
    cpuUsage: () => process.cpuUsage(),
    rssBytes: () => process.memoryUsage.rss(),
    ...(childPids ? { children: psChildren(childPids, run) } : {}),
  };
}
