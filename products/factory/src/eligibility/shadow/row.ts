import type { RankWhy } from "../rank.js";

/*
 * Shadow row (TP-5755 PLAN 5.5): one JSON object per line, task keys only and never titles, so a row is safe to quote
 * in a public pull request. `kind` is a closed union with no `dispatched` member: the shadow can only say what it would do.
 * v2 (TP-6960) is v1 plus the optional `why`, so `v` stays 1 on a row without it and every v1 reader still reads both.
 */

interface RowLane {
  initiative: string;
  tag: string | null;
  /** Set on a lane that takes only this repo's tasks. */
  repo?: string;
  /** Set on the lane that takes the tasks no other lane claims. */
  catch_all?: true;
}

export type Stage = "eligibility" | "admission" | "upkeep" | "intake" | "stop";

/**
 * What the lane was judged against: the owner's selected bets, its phase-2 sheet's proposed ones while none is selected,
 * or its open backlog with no bet required.
 */
type Basis = "selected" | "proposed-sheet" | "backlog";

interface WakeRow {
  v: 1;
  kind: "wake";
  wake: string;
  at: string;
  build: string;
  rule_hash: string;
  lanes: number;
  /** "file" when any lane's plan came from the plan store because the daemon has no `plan.*` rpc; absent when no plan was read. */
  plan_read?: "rpc" | "file";
  /** "file" when lane visibility was rebuilt from the initiative files because the daemon's inventory has no verdict field. */
  visibility_read?: "rpc" | "file";
  /** The rank inputs that could not be read, so no task was lifted by them; absent when every one was read. */
  rank_unread?: string[];
}

/** Set on a candidate whose pass needed the rule file's relax list, beside the codes the strict rules gave it. */
interface RelaxedFields {
  relaxed?: string[];
  strict_codes?: string[];
}

interface LaneRowBase {
  v: 1;
  wake: string;
  at: string;
  lane: RowLane;
  week: string;
  basis: Basis;
  /** On a proposed-sheet row when the rule file pins the sheets' week, which may differ from the calendar `week`. */
  sheet_week?: string;
}

export interface WouldDispatchRow extends LaneRowBase, RelaxedFields {
  kind: "would-dispatch";
  task: string;
  /** Null under the backlog basis for a task in no bet. */
  bet: string | null;
  rank: number;
  slot: number;
  free: number;
  class: string | null;
  /** The rank v2 components, when the rule file has a `rank` block. */
  why?: RankWhy;
}

export interface RefusedRow extends LaneRowBase, RelaxedFields {
  kind: "refused";
  /** Null for a lane-level hold with no candidate task, so an empty held lane still shows. */
  task: string | null;
  stage: Stage;
  codes: string[];
  details?: string[];
  rank?: number;
  numbers?: Record<string, number>;
  /** A task stopped by its fix rounds: a planner looks once, and after that look the task parks. */
  next?: "planner-once" | "park";
  /** The bet's one owner question; shadow only records that it would be asked and files nothing. */
  would_ask?: true;
}

export type ShadowRow = WakeRow | WouldDispatchRow | RefusedRow;
