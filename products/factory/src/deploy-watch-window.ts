type Health = Record<string, unknown>;

/** How long a freshly deployed serve is watched after its sha checks out, and how often. */
export interface WatchWindow {
  windowMs: number;
  intervalMs: number;
  /** Probes in a row with no answer before serve counts as down; one slow answer under load is not. */
  missLimit: number;
  /** How long reads may be unavailable, in total across the watch, before the deploy is held; absent keeps `UNAVAILABLE_CAP_MS`. */
  unavailableCapMs?: number;
}

/** A 403, 422 or 429 from `/health` says serve is rate limited or cannot be read, not that it is down, so it is neither healthy nor an error. */
export const UNAVAILABLE: unique symbol = Symbol("unavailable");
const UNAVAILABLE_CAP_MS = 10 * 60_000;

/** One `/health` probe: the body, no answer, or `UNAVAILABLE`. */
export type Probe = Health | null | typeof UNAVAILABLE;

/** Outside the watch an unavailable read is no answer; only the watch tells it from an error. */
export const answerOf = (probe: Probe): Health | null => (probe === UNAVAILABLE ? null : probe);

/** A watch that ends neither steady nor failed: the deploy stays on the new build and is held for a person. */
export interface WatchHeld {
  held: string;
}

/**
 * No start-up grace: the sha poll already waited for a first answer, and three live-pid misses take about 3 × 45 s,
 * longer than this window and the 17–32 s Shepherd resync after a restart (TP-2433). A grace would only hide a serve hung from the start.
 */
export const DEFAULT_WATCH_WINDOW: WatchWindow = { windowMs: 120_000, intervalMs: 10_000, missLimit: 3 };

/** The first probe of a tick waits this long; a timeout from a live pid is then retried for `SLOW_PROBE_TIMEOUT_MS`. */
export const FAST_PROBE_TIMEOUT_MS = 5_000;
export const SLOW_PROBE_TIMEOUT_MS = 30_000;

/**
 * What a deploy's watch sets out to prove: build `sha` stays up and breaks no run until `windowEnd`, epoch ms. The watch records it as the window opens
 * and reads `windowEnd` on every tick, so a later change can move it.
 */
export interface WatchIntent {
  sha: string;
  windowEnd: number;
}

/** What the watch reads; the deployer passes its own `/health` probe, clock and pid check. */
interface WatchPorts {
  probe: (timeoutMs: number) => Promise<Probe>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  alive: (pid: number) => boolean;
  /** Called once as the window opens; absent records nothing. */
  record?: (intent: WatchIntent) => void;
  /** Told, as the window ends, what the watch saw but did not count against the build, one newline-terminated line; absent reports nothing. */
  report?: (text: string) => void;
}

/** How serve stood just before the restart and just after it. */
interface WatchBaseline {
  /** The answer that confirmed the sha; the pid is held to it. */
  confirmed: Health;
  /** The drain's last answer before the restart, or null when serve was silent then; run errors are judged against it. */
  atRestart: Health | null;
}

/** A named field of an object, or undefined for anything else; `/health` is untrusted JSON. */
const field = (value: unknown, key: string): unknown => (typeof value === "object" && value !== null ? Object.entries(value).find(([name]) => name === key)?.[1] : undefined);

export function buildShaOf(health: Health | null | undefined): string | undefined {
  const sha = field(health?.build, "sha");
  return typeof sha === "string" ? sha : undefined;
}

const RECOVERY = "recovery_required";

const count = (health: Health, status: string): number => {
  const value = field(health.runs, status);
  return typeof value === "number" ? value : 0;
};

/** The ids `/health` lists as recovery_required, or undefined from a build that counts them only. */
function recoveryIds(health: Health): readonly string[] | undefined {
  const ids = health.recoveryRequired;
  return Array.isArray(ids) && ids.every((id) => typeof id === "string") ? ids : undefined;
}

const stringsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []);

/** The recovery_required ids `/health` says have a closed or merged PR, or that strict replay parked for the diverged sweep to restart or end. */
const excusedIds = (health: Health): ReadonlySet<string> => new Set([...stringsOf(health.recoveryPrClosed), ...stringsOf(health.recoveryReplayDiverged)]);

/** The diverged runs serve's sweep restarted, each with its successor, as `/health` lists them. */
function restartsOf(health: Health): string[] {
  const restarts: unknown[] = Array.isArray(health.divergedRestarts) ? health.divergedRestarts : [];
  return restarts.flatMap((restart) => {
    const [runId, newRunId] = [field(restart, "runId"), field(restart, "newRunId")];
    return typeof runId === "string" && typeof newRunId === "string" ? [`${runId} -> ${newRunId}`] : [];
  });
}

/** What a changed workflow shape did to runs in flight: neither a restart with a successor nor a park awaiting the sweep is a failure of the build (TP-3889). */
function divergedReport(health: Health): string | undefined {
  const [restarted, parked] = [restartsOf(health), stringsOf(health.recoveryReplayDiverged)];
  if (restarted.length === 0 && parked.length === 0) return undefined;
  const parts = [
    ...(restarted.length > 0 ? [`${restarted.length} run(s) restarted (${restarted.join(", ")})`] : []),
    ...(parked.length > 0 ? [`${parked.length} run(s) parked for the diverged sweep (${parked.join(", ")})`] : []),
  ];
  return `replay diverged under the new build, not counted against it: ${parts.join("; ")}`;
}

/** The run an entry of `carriedTimeouts` names, when its timer was no shorter than the one the old serve published in `bounds`. */
function carriedRun(entry: unknown, bounds: unknown): string[] {
  const [runId, timer, afterMs] = [field(entry, "runId"), field(entry, "timer"), field(entry, "afterMs")];
  const bound = typeof timer === "string" ? field(bounds, timer) : undefined;
  return typeof runId === "string" && typeof afterMs === "number" && typeof bound === "number" && afterMs >= bound ? [runId] : [];
}

/**
 * The failed runs `end` lists as ended by a timer that began before the restart. The new build writes that list, so each timer is held to the old serve's
 * own bound: with no answer from the old serve, or one that published none, no run is excused.
 */
function carriedSince(atRestart: Health | null, end: Health): string[] {
  const entries: unknown[] = Array.isArray(end.carriedTimeouts) ? end.carriedTimeouts : [];
  return [...new Set(entries.flatMap((entry) => carriedRun(entry, atRestart?.ciWaitBounds)))];
}

/** The ids the drain still saw busy when it let the restart go. */
function interruptedBy(atRestart: Health | null): ReadonlySet<string> {
  const busy: unknown[] = Array.isArray(atRestart?.busy) ? atRestart.busy : [];
  return new Set(busy.map((run) => field(run, "runId")).filter((id): id is string => typeof id === "string"));
}

/**
 * Runs parked as recovery_required since `before`, leaving out runs the restart interrupted mid-step: parking them is what a restart does.
 * A run whose PR is closed or merged is left out too: it has no open PR the build could break (TP-3220).
 * So is a run strict replay parked as diverged: the sweep restarts it or ends it, and it neither failed nor threw (TP-3889).
 * A `before` that counts without listing ids stands for its count of parked runs.
 */
function newlyParked(before: Health, end: Health, interrupted: ReadonlySet<string>): number {
  const now = recoveryIds(end);
  if (now === undefined) return count(end, RECOVERY) - count(before, RECOVERY);
  const excused = excusedIds(end);
  const fresh = now.filter((id) => !interrupted.has(id) && !excused.has(id));
  const was = recoveryIds(before);
  return was === undefined ? fresh.length - count(before, RECOVERY) : fresh.filter((id) => !was.includes(id)).length;
}

/**
 * Run errors the window added, judged once at its end, so a held run that reads recovery_required for a tick while it is re-adopted is none.
 * A new failed run counts, since a restart repeats or parks a step and never fails one, so a failure has a new cause.
 * The exception is a run ended by a wait that began before the restart and ran out its own timer: the old build's would have too (TP-7011).
 */
function addedErrors({ confirmed, atRestart }: WatchBaseline, end: Health): number {
  const before = atRestart ?? confirmed;
  const failed = count(end, "failed") - count(before, "failed") - carriedSince(atRestart, end).length;
  return Math.max(0, failed) + Math.max(0, newlyParked(before, end, interruptedBy(atRestart)));
}

/** A wrong sha or a new pid is no blip, so either ends the watch on the tick that reads it. */
function drift(baseline: Health, health: Health, target: string): string | undefined {
  const sha = buildShaOf(health);
  if (sha !== target) return `/health reports build ${sha ?? "none"}, not ${target}`;
  return health.pid === baseline.pid ? undefined : `serve restarted (pid ${String(baseline.pid)} -> ${String(health.pid)})`;
}

/** One tick's liveness: an answer or none, either after the slow retry or without it. */
type Reading = { kind: "answer"; health: Health; slow: boolean; latencyMs: number } | { kind: "miss"; slow: boolean; latencyMs: number };

/** A live pid earns a null a second, longer probe before the tick gives up; a dead pid cannot answer, so it gets none. */
async function read(ports: WatchPorts, baseline: Health): Promise<Reading | typeof UNAVAILABLE> {
  const started = ports.now();
  const answered = (health: Health | null, slow: boolean): Reading => {
    const latencyMs = ports.now() - started;
    return health === null ? { kind: "miss", slow, latencyMs } : { kind: "answer", health, slow, latencyMs };
  };
  const quick = await ports.probe(FAST_PROBE_TIMEOUT_MS);
  if (quick === UNAVAILABLE) return UNAVAILABLE;
  if (quick !== null) return answered(quick, false);
  const pid = baseline.pid;
  if (typeof pid !== "number" || !ports.alive(pid)) return answered(null, false);
  const retried = await ports.probe(SLOW_PROBE_TIMEOUT_MS);
  return retried === UNAVAILABLE ? UNAVAILABLE : answered(retried, true);
}

const describeLatency = (reading: Reading): string => (reading.kind === "miss" ? `no answer in ${Math.round(reading.latencyMs / 1000)} s` : `${(reading.latencyMs / 1000).toFixed(1)} s`);

/**
 * The window's verdict once it has run out; the last tick is an answer, since a miss keeps the window open.
 * Run errors must stand on the last two answers, so no single tick decides them.
 */
function atWindowEnd(readings: readonly Reading[], baseline: WatchBaseline, during: string, report?: (text: string) => void): string | undefined {
  const answers = readings.flatMap((reading) => (reading.kind === "answer" ? [reading.health] : [])).slice(-2);
  if (answers.length === 0) return undefined;
  const diverged = divergedReport(answers.at(-1)!);
  if (diverged !== undefined) report?.(`${diverged}\n`);
  const carried = carriedSince(baseline.atRestart, answers.at(-1)!);
  if (carried.length > 0) report?.(`${carried.length} run(s) failed on a timer that began before the restart, not counted against the build: ${carried.join(", ")}\n`);
  const added = Math.min(...answers.map((health) => addedErrors(baseline, health)));
  if (added > 0) return `${added} more run(s) failed or need recovery ${during}`;
  return readings.every((reading) => reading.slow) ? `serve answered slowly on every probe (${readings.map(describeLatency).join(", ")}) ${during}` : undefined;
}

/** Starts the window now and records it; a copy goes out so the record is a snapshot. */
function openWindow(ports: WatchPorts, intent: WatchIntent, window: WatchWindow): WatchIntent {
  intent.windowEnd = ports.now() + window.windowMs;
  ports.record?.({ ...intent });
  return intent;
}

function heldAtCap(unavailableMs: number, capMs: number, during: string): WatchHeld | undefined {
  return unavailableMs >= capMs ? { held: `/health stayed unavailable (rate limited or unreadable) for ${Math.round(capMs / 1000)} s ${during}` } : undefined;
}

/**
 * Undefined when serve held steady for the whole window, else why not; `baseline.confirmed` is the answer that confirmed the sha.
 * Every tick with no answer counts toward the miss limit, whether or not the pid lives; a live pid only buys the slower retry first.
 * An answer that needed the retry is slow, not a miss, and a window of nothing but slow probes rolls back.
 * A miss still open when the window ends keeps the watch probing until an answer or the miss limit, so a serve that dies or hangs late is not deployed.
 * Run errors are judged at the end only: a run re-adopted after the restart may read recovery_required for a tick or two.
 * An unavailable read is neither: it keeps the window open, and when reads return the window restarts on fresh probes.
 * Unavailable time adds up across the whole watch and is never reset by a restart, so reads that flicker still end it: as held, never as a rollback.
 */
export async function watchServe(ports: WatchPorts, baseline: WatchBaseline, target: string, window: WatchWindow): Promise<string | WatchHeld | undefined> {
  const intent = openWindow(ports, { sha: target, windowEnd: 0 }, window);
  const during = `during the ${Math.round(window.windowMs / 1000)} s watch`;
  let readings: Reading[] = [];
  let misses = 0;
  let unavailableMs = 0;
  let streak = false;
  while (ports.now() < intent.windowEnd || misses > 0 || streak) {
    const tickStart = ports.now();
    await ports.sleep(Math.max(1, window.intervalMs));
    const reading = await read(ports, baseline.confirmed);
    if (reading === UNAVAILABLE) {
      unavailableMs += ports.now() - tickStart;
      streak = true;
      const held = heldAtCap(unavailableMs, window.unavailableCapMs ?? UNAVAILABLE_CAP_MS, during);
      if (held !== undefined) return held;
      continue;
    }
    if (streak) {
      [streak, readings, misses] = [false, [], 0];
      openWindow(ports, intent, window);
    }
    readings.push(reading);
    misses = reading.kind === "miss" ? misses + 1 : 0;
    if (misses >= Math.max(1, window.missLimit)) return `serve stopped answering /health (${misses} probes in a row) ${during}`;
    const why = reading.kind === "answer" ? drift(baseline.confirmed, reading.health, target) : undefined;
    if (why !== undefined) return `${why} ${during}`;
  }
  return atWindowEnd(readings, baseline, during, ports.report);
}
