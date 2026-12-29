import { machineSlots, type LaneSignals } from "../back-pressure.js";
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

export interface SharedLane {
  rows: ShadowRow[];
  /** Absent on a lane the machine's slots do not bound: no rank block, or no roster reading, which holds the lane by itself. */
  share?: LaneShare;
}

export function laneShare(lane: ShadowLane, signals: LaneSignals, rank: RuleFile["rank"]): LaneShare | undefined {
  const machineFree = signals.resources && machineSlots(signals.resources);
  if (rank === undefined || machineFree === undefined) return undefined;
  return { weight: lane.weight ?? 1, inFlight: signals.openPrs ?? 0, machineFree };
}

const picksOf = (rows: readonly ShadowRow[]): WouldDispatchRow[] => rows.filter((row) => row.kind === "would-dispatch");

function pastShare(row: WouldDispatchRow, numbers: Record<string, number>): RefusedRow {
  const { v, wake, at, lane, week, basis, sheet_week, task, rank, relaxed, strict_codes } = row;
  const base = { v, wake, at, lane, week, basis, ...(sheet_week !== undefined && { sheet_week }) };
  return { ...base, kind: "refused", task, stage: "admission", rank, codes: ["machine-slots"], numbers, ...(relaxed && { relaxed }), ...(strict_codes && { strict_codes }) };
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
export function shareSlots(lanes: readonly SharedLane[]): ShadowRow[] {
  const machineFree = Math.min(...lanes.flatMap(({ share }) => share?.machineFree ?? []));
  if (!Number.isFinite(machineFree)) return lanes.flatMap(({ rows }) => rows);
  const granted = allocateSlots(demands(lanes), machineFree);
  return lanes.flatMap(({ rows, share }, at) => {
    if (share === undefined) return rows;
    const laneSlots = granted.filter((lane) => lane === String(at)).length;
    return rows.map((row) => (row.kind === "would-dispatch" && row.slot > laneSlots ? pastShare(row, { laneSlots, machineFree }) : row));
  });
}
