import { readEdges, type Bet, type Task } from "@titan-design/pm";
import { z } from "zod";

/*
 * Rank v2 (TP-6960, owner-unblock plan 2.2): a direction tier that dominates, then value over cost inside a tier. Pure
 * and deterministic, no model call; every weight is data in the rule file's `rank` block, so its hash names the ranking.
 */

const weight = z.number().nonnegative();
const factor = z.number().positive();

/** Each absent key takes the plan's starting value. */
export const RankSchema = z
  .object({
    lane: z.object({ product: weight.default(1), upkeep: weight.default(0.5) }).strict().prefault({}),
    severity: z.object({ critical: weight.default(8), high: weight.default(5), medium: weight.default(3), low: weight.default(1), unset: weight.default(2) }).strict().prefault({}),
    unblock: z.object({ perDependent: weight.default(2), ownerUnblock: weight.default(3), perStalledRun: weight.default(1) }).strict().prefault({}),
    age: z.object({ daysPerPoint: factor.default(14), max: weight.default(2) }).strict().prefault({}),
    cost: z.object({ unsetEstimate: factor.default(3), adversaryRisk: factor.default(1.5), ownerStepsRisk: factor.default(1.25) }).strict().prefault({}),
    /** How long an owner-intent digest line keeps lifting the tasks it quotes. */
    intentDays: z.number().int().positive().default(21),
  })
  .strict();

export type RankRules = z.infer<typeof RankSchema>;

export interface RankFacts {
  initiative: string;
  /** Today as `YYYY-MM-DD`. */
  today: string;
  /** The open tasks whose deps count as waiting on a candidate: the whole initiative's, not only the lane's. */
  openTasks: readonly Task[];
  /** The latest date an owner-intent digest line quoted each task key. */
  intentDates?: ReadonlyMap<string, string>;
  /** How many stalled Shepherd runs each task key names. */
  stalledRuns?: ReadonlyMap<string, number>;
}

type DirectionSource = "selected-bet" | "owner-intent" | "owner-tag" | "owner-filed" | "proposed-bet" | "none";

/** Why a task ranks where it does: every component of its score, as computed. */
export interface RankWhy {
  direction: { d: 0 | 1 | 2 | 3; source: DirectionSource };
  value: { lane: number; severity: number; unblock: number; age: number };
  cost: { estimate: number; risk: number };
  /** What the lane's open PRs added to the score, below zero; absent when they added nothing. */
  openPrs?: number;
  score: number;
}

interface Candidate {
  task: Task;
  bet?: Bet;
}

const DAY_MS = 86_400_000;
const OWNER_TAGS = ["owner-unblock", "owner-ask-resolved"];
const ADVERSARY_TAGS = ["kind:security", "g10", "authority", "policy"];

const round = (n: number, places: number): number => Number(n.toFixed(places));

const hasTag = (task: Task, tags: readonly string[]): boolean => (task.tags ?? []).some((tag) => tags.includes(tag));

const daysBetween = (from: string, today: string): number => (Date.parse(today) - Date.parse(from.slice(0, 10))) / DAY_MS;

function directionOf({ task, bet }: Candidate, facts: RankFacts, rules: RankRules): RankWhy["direction"] {
  if (bet?.state === "selected") return { d: 3, source: "selected-bet" };
  const quoted = facts.intentDates?.get(`${facts.initiative}/${task.id}`);
  if (quoted !== undefined && daysBetween(quoted, facts.today) <= rules.intentDays) return { d: 3, source: "owner-intent" };
  if (hasTag(task, OWNER_TAGS)) return { d: 2, source: "owner-tag" };
  if (task.source === "owner") return { d: 2, source: "owner-filed" };
  return bet?.state === "proposed" ? { d: 1, source: "proposed-bet" } : { d: 0, source: "none" };
}

function unblockOf(task: Task, facts: RankFacts, rules: RankRules): number {
  const dependents = facts.openTasks.filter((other) => readEdges(other).dep.includes(task.id)).length;
  const stalled = facts.stalledRuns?.get(`${facts.initiative}/${task.id}`) ?? 0;
  const tagged = hasTag(task, ["owner-unblock"]) ? rules.unblock.ownerUnblock : 0;
  return dependents * rules.unblock.perDependent + tagged + stalled * rules.unblock.perStalledRun;
}

/** Rounded before it is scored, so the components a row or `--explain` shows give exactly the score shown. */
function ageOf(task: Task, facts: RankFacts, rules: RankRules): number {
  const points = Math.max(0, daysBetween(task.created, facts.today)) / rules.age.daysPerPoint;
  return round(Math.min(points, rules.age.max), 1);
}

function riskOf(task: Task, rules: RankRules): number {
  if (task.kind === "security" || hasTag(task, ADVERSARY_TAGS)) return rules.cost.adversaryRisk;
  return (task.owner_steps ?? []).length > 0 ? rules.cost.ownerStepsRisk : 1;
}

/** The score is rounded to what is printed, so two tasks that print equal scores do tie. */
export function rankTask(candidate: Candidate, facts: RankFacts, rules: RankRules): RankWhy {
  const { task } = candidate;
  const value = {
    lane: rules.lane[task.class ?? "product"],
    severity: rules.severity[task.severity ?? "unset"],
    unblock: unblockOf(task, facts, rules),
    age: ageOf(task, facts, rules),
  };
  const cost = { estimate: task.estimate ?? rules.cost.unsetEstimate, risk: riskOf(task, rules) };
  const score = round((value.lane * value.severity + value.unblock + value.age) / (cost.estimate * cost.risk), 2);
  return { direction: directionOf(candidate, facts, rules), value, cost, score };
}

/** The rank with the lane's back-pressure adjustment in its score; the direction tier still dominates. */
export function adjustScore(why: RankWhy, adjustment: number): RankWhy {
  return adjustment === 0 ? why : { ...why, openPrs: adjustment, score: round(why.score + adjustment, 2) };
}

const idNumber = (id: string): number => Number(id.slice(id.lastIndexOf("-") + 1));

/** Oldest first; the id breaks any tie. */
export const byAge = (a: Task, b: Task): number => a.created.localeCompare(b.created) || idNumber(a.id) - idNumber(b.id);

/** Direction tier, then score. */
export const byWhy = (a: RankWhy, b: RankWhy): number => b.direction.d - a.direction.d || b.score - a.score;

/** Direction tier, then score, then oldest first. */
export function rankOrder(a: { task: Task; why: RankWhy }, b: { task: Task; why: RankWhy }): number {
  return byWhy(a.why, b.why) || byAge(a.task, b.task);
}

const factorText = (n: number): string => (Number.isInteger(n) ? n.toFixed(1) : String(n));

/** One line such as `AL-1 1.14 = (1.0×3 + 2 + 0.7) / (5×1.0) · D0`. */
export function explainRank(id: string, { direction, value, cost, openPrs, score }: RankWhy): string {
  const lost = openPrs === undefined ? "" : ` - ${-openPrs}`;
  return `${id} ${score} = (${factorText(value.lane)}×${value.severity} + ${value.unblock} + ${value.age}) / (${cost.estimate}×${factorText(cost.risk)})${lost} · D${direction.d}`;
}

interface LaneDemand {
  lane: string;
  weight: number;
  inFlight: number;
  /** Eligible tasks free of holds. */
  waiting: number;
}

/**
 * Hands each free slot to the lane with the largest deficit (weight × slots, less what it has in flight or was just
 * given). The last slot skips a lane that took every one before it while another lane still has work.
 */
export function allocateSlots(lanes: readonly LaneDemand[], slots: number): string[] {
  const states = lanes.map((lane) => ({ ...lane, given: 0 }));
  const deficit = (lane: (typeof states)[number]): number => lane.weight * slots - lane.inFlight - lane.given;
  const granted: string[] = [];
  while (granted.length < slots) {
    const open = states.filter((lane) => lane.given < lane.waiting);
    const last = slots > 1 && granted.length === slots - 1;
    const others = open.filter((lane) => lane.given < granted.length);
    const next = [...(last && others.length > 0 ? others : open)].sort((a, b) => deficit(b) - deficit(a))[0];
    if (next === undefined) break;
    next.given += 1;
    granted.push(next.lane);
  }
  return granted;
}
