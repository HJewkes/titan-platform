import { machineSlots, type Admission, type LaneSignals } from "../back-pressure.js";
import type { Component } from "../lane-components.js";
import { allocateSlots, byWhy } from "../rank.js";
import type { RefusedRow, ShadowRow, WouldDispatchRow } from "./row.js";
import type { RuleFile, ShadowLane } from "./rule-file.js";

/*
 * The machine's free headless slots shared out over a wake's lanes (owner-unblock plan 2.2, "Fairness across lanes").
 * Each lane is judged alone first; this is the one place that sees them together, so a limit lanes share belongs here.
 */

interface LaneShare {
  weight: number;
  inFlight: number;
  /** Headless agents the machine could still start when this lane was read. */
  machineFree: number;
}

/** What the repo open-PR cap needs from a lane on the resources model. */
interface RepoCap {
  /** Lower-cased; undefined is an unmapped lane, which may land in any repo. */
  repos: ReadonlySet<string> | undefined;
  open: Readonly<Record<string, number>>;
  limit: number;
}

export interface SharedLane {
  rows: ShadowRow[];
  /** Absent on a lane the machine's slots do not bound: no rank block, or no roster reading, which holds the lane by itself. */
  share?: LaneShare;
  /** Absent on the landing model, or with no per-repo count, which leaves the lane no pick. */
  cap?: RepoCap;
}

export function laneShare(lane: ShadowLane, signals: LaneSignals, rank: RuleFile["rank"]): LaneShare | undefined {
  const machineFree = signals.resources && machineSlots(signals.resources);
  if (rank === undefined || machineFree === undefined) return undefined;
  return { weight: lane.weight ?? 1, inFlight: signals.openPrs ?? 0, machineFree };
}

export function repoCap(components: readonly Component[] | undefined, { repoSlots }: Admission, { resources }: LaneSignals): RepoCap | undefined {
  if (repoSlots === undefined || resources?.repoOpenPrs === undefined) return undefined;
  const repos = components && new Set(components.filter((component) => component !== "factory-deploy").map((component) => component.slice("main:".length).toLowerCase()));
  const open = Object.fromEntries(Object.entries(resources.repoOpenPrs).map(([repo, count]) => [repo.toLowerCase(), count]));
  return { repos, open, limit: repoSlots.repoOpenPrsLimit };
}

const picksOf = (rows: readonly ShadowRow[]): WouldDispatchRow[] => rows.filter((row) => row.kind === "would-dispatch");

function refused(row: WouldDispatchRow, code: "machine-slots" | "repo-open-prs", numbers: Record<string, number>): RefusedRow {
  const { v, wake, at, lane, week, basis, sheet_week, task, rank, relaxed, strict_codes } = row;
  const base = { v, wake, at, lane, week, basis, ...(sheet_week !== undefined && { sheet_week }) };
  return { ...base, kind: "refused", task, stage: "admission", rank, codes: [code], numbers, ...(relaxed && { relaxed }), ...(strict_codes && { strict_codes }) };
}

/** The lanes with a pick, best first pick first, so `allocateSlots` breaks an even deficit by rank. */
function demands(lanes: readonly SharedLane[]) {
  return lanes
    .flatMap(({ rows, share }, at) => {
      const picks = picksOf(rows);
      const why = picks[0]?.why;
      return share === undefined || why === undefined ? [] : [{ lane: String(at), weight: share.weight, inFlight: share.inFlight, waiting: picks.length, why }];
    })
    .sort((a, b) => byWhy(a.why, b.why));
}

/** Every lane's rows, with the picks past the lane's share of the machine's free slots refused as `machine-slots`. */
function shareMachine(lanes: readonly SharedLane[]): { rows: ShadowRow[][]; order: number[] } {
  const machineFree = Math.min(...lanes.flatMap(({ share }) => share?.machineFree ?? []));
  const unbounded = lanes.flatMap(({ rows, share }, at) => (share === undefined ? picksOf(rows).map(() => at) : []));
  if (!Number.isFinite(machineFree)) return { rows: lanes.map(({ rows }) => rows), order: unbounded };
  const granted = allocateSlots(demands(lanes), machineFree);
  const shared = lanes.map(({ rows, share }, at) => {
    if (share === undefined) return rows;
    const laneSlots = granted.filter((lane) => lane === String(at)).length;
    return rows.map((row) => (row.kind === "would-dispatch" && row.slot > laneSlots ? refused(row, "machine-slots", { laneSlots, machineFree }) : row));
  });
  return { rows: shared, order: [...granted.map(Number), ...unbounded] };
}

/** Counts the wake's picks against every repo they could land in; returns the numbers of the repo that has no slot left. */
function repoCounter() {
  const taken = new Map<string, number>();
  let anyRepo = 0;
  return ({ repos, open, limit }: RepoCap): Record<string, number> | undefined => {
    // The empty name stands for a repo with no count and no pick yet, which an unmapped lane may still land in.
    const names = [...(repos ?? ["", ...Object.keys(open), ...taken.keys()])];
    for (const repo of names) {
      const granted = (taken.get(repo) ?? 0) + anyRepo;
      const repoOpenPrs = open[repo] ?? 0;
      if (repoOpenPrs + granted >= limit) return { repoOpenPrs, repoOpenPrsLimit: limit, granted };
    }
    if (repos === undefined) anyRepo += 1;
    else for (const repo of repos) taken.set(repo, (taken.get(repo) ?? 0) + 1);
    return undefined;
  };
}

/** Every lane's rows, with the picks no slot is left for refused: the machine's slots are shared first, then each repo's cap. */
export function shareSlots(lanes: readonly SharedLane[]): ShadowRow[] {
  const { rows, order } = shareMachine(lanes);
  const take = repoCounter();
  const next = lanes.map(() => 0);
  const over = new Map<ShadowRow, RefusedRow>();
  for (const at of order) {
    const pick = picksOf(rows[at]!)[next[at]!++];
    const cap = lanes[at]!.cap;
    const numbers = pick && cap && take(cap);
    if (pick && numbers) over.set(pick, refused(pick, "repo-open-prs", numbers));
  }
  return rows.flat().map((row) => over.get(row) ?? row);
}
