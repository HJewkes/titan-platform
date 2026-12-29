import type { Bet, Freeze, OutOfScope, Outcome, Task } from "@titan-design/pm";
import { policyRefusals, type PolicyCode, type Relaxation, type SelectionPolicy } from "./intake.js";
import { adjustScore, byAge, rankOrder, rankTask, type RankFacts, type RankRules, type RankWhy } from "./rank.js";

/*
 * The selection policy (operating model PROPOSAL 2.2, TP-5453 P4): which open tasks the dispatcher may take, and in
 * what order. Pure and deterministic; no model call. Back-pressure (PROPOSAL 2.3) is back-pressure.ts.
 */

/** The closed set of reasons a task is refused; one task may carry several. */
type RefusalCode =
  | "no-bet"
  | "bet-not-selected"
  | "no-done-when"
  | "not-in-bet"
  | "no-owner-steps"
  | "no-fold"
  | "frozen"
  | "out-of-scope"
  | "unreadable"
  | PolicyCode;

interface Refusal {
  code: RefusalCode;
  detail: string;
}

export interface PlanView {
  initiative: string;
  /** The week's selected bets, in the owner's stated order. */
  bets: readonly Bet[];
  /** Freezes still in force; `freezeActive` in active-work.ts decides which ones are. */
  freezes: readonly Freeze[];
  outOfScope: readonly OutOfScope[];
  /** The initiative's success statements; read only when a policy judges `outcome-retired`. */
  outcomes?: readonly Outcome[];
  /** "backlog" judges a task without requiring a bet, a fold or an owner_steps list; absent means a bet is required. */
  basis?: "backlog";
}

interface EligibleTask {
  task: Task;
  /** Absent only under the backlog basis, on a task no bet of the plan lists. */
  bet?: Bet;
  /** Set only on a pass the policy's relax list allowed: the relaxations used and the strict verdict's codes. */
  relaxed?: Relaxation[];
  strictCodes?: RefusalCode[];
  /** Set only when the list was ordered by rank v2. */
  why?: RankWhy;
}

/**
 * A selection policy that may also carry the rule file's rank weights; without them the owner's bet order stands.
 * `rankFacts` absent ranks against the candidates alone.
 */
export type RankedPolicy = SelectionPolicy & { rank?: RankRules; rankFacts?: Omit<RankFacts, "initiative" | "today"> };

export interface RefusedTask {
  id: string;
  refusals: Refusal[];
}

export interface Eligibility {
  eligible: EligibleTask[];
  refused: RefusedTask[];
}

const taskKey = (initiative: string, task: Task): string => `${initiative}/${task.id}`;

function betRefusals(task: Task, key: string, bet: Bet | undefined): Refusal[] {
  if (task.bet === undefined) return [{ code: "no-bet", detail: "names no bet" }];
  if (bet === undefined) return [{ code: "bet-not-selected", detail: `${task.bet} is not a selected bet this week` }];
  if (bet.tasks?.includes(key)) return [];
  // A selector has no defined grammar yet, so a bet that only names one approves no task by it.
  const why = bet.tasks === undefined ? `${bet.id} names tasks by selector, which is not evaluated` : `${bet.id} does not list ${key}`;
  return [{ code: "not-in-bet", detail: why }];
}

function freezeApplies(freeze: Freeze, task: Task): boolean {
  // An unevaluated selector is read as covering every task: a freeze fails closed.
  return freeze.tag === undefined || (task.tags ?? []).includes(freeze.tag);
}

function doneWhenRefusals(task: Task): Refusal[] {
  const refusals: Refusal[] = [];
  if ((task.done_when ?? "").trim() === "") refusals.push({ code: "no-done-when", detail: "has no done_when" });
  return refusals;
}

function fieldRefusals(task: Task): Refusal[] {
  const refusals = doneWhenRefusals(task);
  if (task.owner_steps === undefined) refusals.push({ code: "no-owner-steps", detail: "owner_steps is absent" });
  if (task.fold === undefined) refusals.push({ code: "no-fold", detail: "fold is not set" });
  return refusals;
}

function planRefusals(task: Task, plan: PlanView): Refusal[] {
  const frozen = plan.freezes
    .filter((freeze) => freezeApplies(freeze, task))
    .map((freeze): Refusal => ({ code: "frozen", detail: `under ${freeze.id}` }));
  const outOfScope = plan.outOfScope
    .filter((record) => (task.tags ?? []).includes(record.id))
    .map((record): Refusal => ({ code: "out-of-scope", detail: `tagged ${record.id}` }));
  return [...frozen, ...outOfScope];
}

/** Every reason the task may not be dispatched under the plan, in rule order; empty when it may. */
function refusalsFor(task: Task, bet: Bet | undefined, plan: PlanView): Refusal[] {
  if (plan.basis === "backlog") return [...doneWhenRefusals(task), ...planRefusals(task, plan)];
  const key = taskKey(plan.initiative, task);
  return [...betRefusals(task, key, bet), ...fieldRefusals(task), ...planRefusals(task, plan)];
}

const CLASS_RANK = { product: 0, upkeep: 1 } as const;

const classRank = (task: Task): number => (task.class === undefined ? 2 : CLASS_RANK[task.class]);

/** A task in no bet sorts after every task in one. */
const NO_BET_ORDER = Number.MAX_SAFE_INTEGER;

/** Rank v2 when both entries were ranked; otherwise the owner's bet order, then product before upkeep, then oldest first; the id breaks any tie. */
function dispatchOrder(a: EligibleTask, b: EligibleTask): number {
  if (a.why !== undefined && b.why !== undefined) return rankOrder({ task: a.task, why: a.why }, { task: b.task, why: b.why });
  return (
    (a.bet?.order ?? NO_BET_ORDER) - (b.bet?.order ?? NO_BET_ORDER) ||
    (a.bet?.id ?? "").localeCompare(b.bet?.id ?? "") ||
    classRank(a.task) - classRank(b.task) ||
    byAge(a.task, b.task)
  );
}

interface Verdict {
  bet: Bet | undefined;
  refusals: Refusal[];
  relaxed: Relaxation[];
  strict: Refusal[];
}

/** The refusal code each relaxation waives. */
const WAIVES: Record<Relaxation, RefusalCode> = { "bet-field": "no-bet", "no-fold": "no-fold", "no-owner-steps": "no-owner-steps" };

const listingBet = (task: Task, plan: PlanView): Bet | undefined => plan.bets.find((bet) => bet.tasks?.includes(taskKey(plan.initiative, task)));

/** The backlog basis trusts only the bet's own list: a task that merely names a selected bet must not gain its rank. */
function strictVerdict(task: Task, plan: PlanView): Verdict {
  const bet = plan.basis === "backlog" ? listingBet(task, plan) : plan.bets.find((candidate) => candidate.id === task.bet);
  const refusals = refusalsFor(task, bet, plan);
  return { bet, refusals, relaxed: [], strict: refusals };
}

/** The strict verdict with the relax list's waivers applied, then the policy's own refusals against the resolved bet. */
function policyVerdict(task: Task, plan: PlanView, policy: SelectionPolicy): Verdict {
  const strict = strictVerdict(task, plan);
  const listed = task.bet === undefined && policy.relax.includes("bet-field") ? listingBet(task, plan) : undefined;
  const relaxed = policy.relax.filter((entry) => strict.refusals.some((refusal) => refusal.code === WAIVES[entry]) && (entry !== "bet-field" || listed !== undefined));
  const waived = new Set(relaxed.map((entry) => WAIVES[entry]));
  const bet = strict.bet ?? listed;
  const refusals = [...strict.refusals.filter((refusal) => !waived.has(refusal.code)), ...policyRefusals(task, bet, plan.outcomes ?? [], policy)];
  return { bet, refusals, relaxed, strict: strict.refusals };
}

const relaxedFields = (verdict: Verdict): Pick<EligibleTask, "relaxed" | "strictCodes"> =>
  verdict.relaxed.length === 0 ? {} : { relaxed: verdict.relaxed, strictCodes: verdict.strict.map((refusal) => refusal.code) };

/** The eligible tasks in rank v2 order, each with the components of its score. */
export function rankEligible(eligible: readonly EligibleTask[], facts: RankFacts, rules: RankRules): EligibleTask[] {
  return eligible.map((entry) => ({ ...entry, why: rankTask(entry, facts, rules) })).sort(dispatchOrder);
}

/** The result with a lane's score adjustment in every rank v2 score. One lane shares one adjustment, so its order stands. */
export function adjustRank(result: Eligibility, adjustment = 0): Eligibility {
  return { ...result, eligible: result.eligible.map((entry) => (entry.why === undefined ? entry : { ...entry, why: adjustScore(entry.why, adjustment) })) };
}

/** Splits candidate tasks into the eligible ones, in dispatch order, and the refused ones with every reason; without a policy only the strict rules apply. */
export function evaluateEligibility(tasks: readonly Task[], plan: PlanView, policy?: RankedPolicy): Eligibility {
  const eligible: EligibleTask[] = [];
  const refused: RefusedTask[] = [];
  for (const task of tasks) {
    const verdict = policy === undefined ? strictVerdict(task, plan) : policyVerdict(task, plan, policy);
    const { bet } = verdict;
    if (verdict.refusals.length === 0 && (bet !== undefined || plan.basis === "backlog")) eligible.push({ task, ...(bet && { bet }), ...relaxedFields(verdict) });
    else refused.push({ id: task.id, refusals: verdict.refusals });
  }
  if (policy?.rank === undefined) return { eligible: eligible.sort(dispatchOrder), refused };
  return { eligible: rankEligible(eligible, { openTasks: tasks, ...policy.rankFacts, initiative: plan.initiative, today: policy.today }, policy.rank), refused };
}
