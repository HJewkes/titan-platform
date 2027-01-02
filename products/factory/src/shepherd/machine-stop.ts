import { stopReason, type MachineReadings, type StopLimits } from "@titan-design/machine-pressure";
import { DEFAULT_SPAWN_LIMITS } from "./spawn-limits.js";
import { DEFAULT_HOLD_WAIT_MS, type PollTiming } from "./review-wait.js";

/**
 * The stops this process has seen, so a step that ends later can ask whether one applied while it ran. It is fed by whoever
 * reads the machine (the spawn gate, the broker's machine_hold refusal) and lives in memory: a restart forgets it, and a stop
 * still in effect after the restart is caught by the next `sample`.
 */
export interface MachineStopWatch {
  /** Records a stop seen at `at` (epoch ms). */
  note(at: number, reason: string): void;
  /** Reads the machine now, notes a stop if there is one, and returns its reason. */
  sample(): string | undefined;
  /** The newest stop noted at or after `from`, or undefined when none was. */
  stoppedSince(from: number): string | undefined;
}

interface MachineStopWatchOptions {
  read: () => MachineReadings;
  /** A function is read at every sample, as the spawn gate reads its limits. */
  limits?: Partial<StopLimits> | (() => Partial<StopLimits>);
  now?: () => number;
}

interface NotedStop {
  at: number;
  reason: string;
}

const MINUTE_MS = 60_000;

/** Keeps the newest stop per minute, so a storm of spawn refusals stays small, and forgets stops older than the hold ceiling. */
export function machineStopWatch({ read, limits, now = Date.now }: MachineStopWatchOptions): MachineStopWatch {
  const stopLimits = (): StopLimits => ({ ...DEFAULT_SPAWN_LIMITS, ...(typeof limits === "function" ? limits() : limits) });
  const stops = new Map<number, NotedStop>();
  const note = (at: number, reason: string) => {
    const minute = Math.floor(at / MINUTE_MS);
    if ((stops.get(minute)?.at ?? -Infinity) <= at) stops.set(minute, { at, reason });
    for (const [key, stop] of stops) if (stop.at < at - DEFAULT_HOLD_WAIT_MS) stops.delete(key);
  };
  return {
    note,
    sample() {
      const reason = stopReason(read(), stopLimits());
      if (reason !== undefined) note(now(), reason);
      return reason;
    },
    stoppedSince(from) {
      const newest = [...stops.values()].filter((stop) => stop.at >= from).sort((a, b) => b.at - a.at)[0];
      return newest?.reason;
    },
  };
}

type Lift = { lifted: true } | { lifted: false; reason: string };

/** Samples the machine every `pollMs` until the stop clears, or answers `lifted: false` with the last reason once `ceilingMs` has passed. */
export async function awaitLift(watch: MachineStopWatch, timing: PollTiming, signal: AbortSignal, ceilingMs: number = DEFAULT_HOLD_WAIT_MS): Promise<Lift> {
  const start = timing.now();
  for (;;) {
    signal.throwIfAborted();
    const reason = watch.sample();
    if (reason === undefined) return { lifted: true };
    const left = ceilingMs - (timing.now() - start);
    if (left <= 0) return { lifted: false, reason };
    await timing.sleep(Math.min(timing.pollMs, left), signal);
  }
}
