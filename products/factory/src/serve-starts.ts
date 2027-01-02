import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Logger } from "@titan-design/daemon";
import { isObjectLike } from "@titan-design/rpc-protocol/narrow";
import type { GithubHealth } from "./github-health.js";
import type { FactoryHost } from "./host.js";

/** Kept beside the daemon pid file, so each state directory, and so each serve, counts its own starts. */
const SERVE_STARTS_FILE = "serve-starts.json";

interface StartsFile {
  starts: number;
  uncleanStarts: number;
  /** The UTC day of the last start, as YYYY-MM-DD. */
  day: string;
  startsOnDay: number;
}

export interface ServeStart {
  startedAt: string;
  /** Every start recorded in this state directory, this one included. */
  restartCount: number;
  /** Starts that found a stale daemon pid file: the previous serve exited without cleaning up. */
  uncleanStartsTotal: number;
  restartsToday: number;
}

const utcDay = (at: Date): string => at.toISOString().slice(0, 10);

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const isStartsFile = (value: unknown): value is StartsFile =>
  isObjectLike(value) && isCount(value.starts) && isCount(value.uncleanStarts) && isCount(value.startsOnDay) && typeof value.day === "string";

function readStarts(path: string): StartsFile | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isStartsFile(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Called once per successful serve start; a missing or unreadable file starts the counts over rather than failing the start. */
export function recordServeStart(stateDir: string, { unclean, now }: { unclean: boolean; now: Date }): ServeStart {
  const path = join(stateDir, SERVE_STARTS_FILE);
  const previous = readStarts(path);
  const day = utcDay(now);
  const next: StartsFile = {
    starts: (previous?.starts ?? 0) + 1,
    uncleanStarts: (previous?.uncleanStarts ?? 0) + (unclean ? 1 : 0),
    day,
    startsOnDay: (previous?.day === day ? previous.startsOnDay : 0) + 1,
  };
  writeFileSync(`${path}.tmp`, `${JSON.stringify(next)}\n`);
  renameSync(`${path}.tmp`, path);
  return { startedAt: now.toISOString(), restartCount: next.starts, uncleanStartsTotal: next.uncleanStarts, restartsToday: next.startsOnDay };
}

/** `restartsToday` reads 0 once the UTC day has turned since this serve started. */
export function serveStartsHealth(start: ServeStart, now: Date): ServeStart & { uptimeSeconds: number } {
  const sameDay = start.startedAt.slice(0, 10) === utcDay(now);
  return {
    startedAt: start.startedAt,
    uptimeSeconds: Math.max(0, Math.floor((now.getTime() - Date.parse(start.startedAt)) / 1000)),
    restartCount: start.restartCount,
    uncleanStartsTotal: start.uncleanStartsTotal,
    restartsToday: sameDay ? start.restartsToday : 0,
  };
}

/** A start record that cannot be written costs /health its start fields, never the start itself. */
export function recordStartOrWarn(stateDir: string, start: { unclean: boolean; now: Date }, log: Logger): ServeStart | undefined {
  try {
    return recordServeStart(stateDir, start);
  } catch (err) {
    log.warn({ err }, "could not record the serve start");
    return undefined;
  }
}

/** Time enough for the loop to poll, which is when Node hands a waiting signal to its listener. */
const SIGNAL_DELIVERY_MS = 10;
/** How long serve answers requests before the build blocks it: the deployer polls /health every 250 ms, then reads the build sha once more. */
const INDEX_SETTLE_MS = 5_000;

/** What a start does between listening and adopting its first run. */
export interface StartOptions {
  /** Resync Shepherd's runs and gates with GitHub before the first adoption; defaults to true. */
  resyncOnStart?: boolean;
  /** How long serve answers requests before it builds a missing finished index; defaults to 5 seconds. */
  indexSettleMs?: number;
}

/**
 * Builds the finished index on a database made before it, which blocks serve for as long as SQLite reads every run.
 * Listening is not enough first: the deployer rolls a start back unless /health answers with its GitHub check done. So
 * this waits for that check, then serves for `indexSettleMs`. Reads stay right without the index, so a failure is only logged.
 */
export async function indexFinishedRuns({ runs }: Pick<FactoryHost, "runs">, github: GithubHealth, log: Logger, options: StartOptions = {}): Promise<void> {
  try {
    if (runs.hasFinishedIndex()) return;
    await github.refresh();
    await sleep(options.indexSettleMs ?? INDEX_SETTLE_MS);
    const startedAt = performance.now();
    await holdingStopSignals(() => runs.ensureFinishedIndex());
    log.info({ ms: Math.round(performance.now() - startedAt) }, "indexed finished runs by completion time");
  } catch (err) {
    log.warn({ err }, "could not index finished runs; reads of recent history stay slow until the next start");
  }
}

/** Runs `work` to its end, then raises again any SIGTERM or SIGINT that came during it, so a stop never throws a long build away. */
async function holdingStopSignals(work: () => void): Promise<void> {
  const caught = new Set<NodeJS.Signals>();
  const hold = (signal: NodeJS.Signals): void => void caught.add(signal);
  process.on("SIGTERM", hold).on("SIGINT", hold);
  try {
    work();
    // A signal that came while `work` blocked the loop reaches its listener only once the loop has polled.
    await sleep(SIGNAL_DELIVERY_MS);
  } finally {
    process.off("SIGTERM", hold).off("SIGINT", hold);
    for (const signal of caught) process.kill(process.pid, signal);
  }
}
