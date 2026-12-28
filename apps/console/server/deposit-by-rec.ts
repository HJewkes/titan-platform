/**
 * The deposit by-rec sweep (TP-6774, slice E of TP-6765): an open owner deposit that carries a recommended option and
 * that the owner left unanswered past its wait takes that option. The wait is the policy's `afterHours` (24 h by default),
 * or the deposit's own `onSilence apply-default afterHours`; `byRecDecision` in owner-queue decides, with its floor in code.
 *
 * The policy file `<stateDir>/auto-by-rec-policy.json` sets the mode. Absent, the mode is shadow: each eligible deposit
 * gets one `would-resolve` row in `<stateDir>/auto-by-rec.jsonl` and nothing else. Live, the answer is filed with
 * `writeAnswer`, the same once-only file an owner's console answer writes and the asker reads, then recorded in the
 * decision log and given one `resolved` row. A policy file that cannot be read turns the sweep off for that pass.
 *
 * A deposit is swept only while it is in the owner's own queue (`readFlow` at the live heads), so one settled elsewhere,
 * superseded by a new head or merged into another row is never answered, and its wait runs from when it last became
 * visible there (`visibleSince`). A pass that cannot read the whole queue does nothing: an unread source may hold the
 * owner's answer.
 *
 * In both modes a deposit of a human-only initiative, or any deposit while active-work cannot say which initiatives are
 * human-only, is skipped before anything is written: the verdict the decision log takes.
 */
import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { BY_REC_POLICY_SCHEMA, BY_REC_RESOLVER, BY_REC_ROW_SCHEMA, byRecDecision, byRecPolicySchema, byRecRowSchema, byRecSubjectOfItem, type ByRecPolicy, type ByRecRow, type OwnerAnswer, type OwnerItem } from "@titan-design/owner-queue";
import { writeAnswer } from "@titan-design/owner-queue/spool";
import { readRestores, readWithdrawal } from "@titan-design/owner-queue/withdraw";
import { liveHeads, readFlow, type ApprovalsSources } from "./approvals.js";
import { exclusionReason, readOnce, type DecisionLog, type HumanOnly } from "./decision-log.js";
import { visibleSince } from "./deposit-visibility.js";
import type { ShepherdSource } from "./shepherd.js";

const POLICY_FILE = "auto-by-rec-policy.json";
const LOG_FILE = "auto-by-rec.jsonl";
const MARKERS_DIR = "auto-by-rec";
const HOUR_MS = 3_600_000;
/** Upstreams often restart with the console, and an unread one costs the whole pass. */
const FIRST_PASS_MS = 60_000;
const JSON_FACTS = z.record(z.string(), z.json());
const BY_REC_ANSWERER = Object.freeze({ ...BY_REC_RESOLVER, channel: "console-sweep" } as const);

type SweepLogger = { warn(fields: Record<string, unknown>, message: string): void };

interface DepositSweepOptions {
  stateDir: string;
  /** Uncached reads: a kept one could miss an answer the owner just gave. */
  sources: ApprovalsSources & { shepherd: Pick<ShepherdSource, "list"> };
  humanOnly: () => Promise<HumanOnly>;
  decisionLog?: DecisionLog;
  now?: () => number;
  logger?: SweepLogger;
}

type Eligible = Extract<ReturnType<typeof byRecDecision>, { eligible: true }>;
type DepositOutcome = { id: string; result: "resolved" | "would-resolve" | "already" | "failed" } | { id: string; result: "skipped"; reason: string };

interface DepositSweepReport {
  mode: ByRecPolicy["mode"];
  outcomes: DepositOutcome[];
  gaps: string[];
}

interface SweepContext extends DepositSweepOptions {
  policy: ByRecPolicy;
  at: Date;
}

const errnoOf = (error: unknown): unknown => (error instanceof Error && "code" in error ? error.code : undefined);

/** A missing file is the shadow default; one that does not parse is off, so a typo never turns the sweep live. */
async function readPolicy(stateDir: string): Promise<{ policy: ByRecPolicy; gap?: string }> {
  const fallback = byRecPolicySchema.parse({ schema: BY_REC_POLICY_SCHEMA });
  try {
    const parsed = byRecPolicySchema.safeParse(JSON.parse(await readFile(path.join(stateDir, POLICY_FILE), "utf8")));
    if (parsed.success) return { policy: parsed.data };
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return { policy: fallback };
  }
  return { policy: { ...fallback, mode: "off" }, gap: `${POLICY_FILE} could not be read; the deposit sweep is off` };
}

/** Facts as JSON values only: a field the deposit leaves out is left out here too. */
function factsOf(item: OwnerItem, decision: Eligible): ByRecRow["facts"] {
  const facts = { asker: item.asker, kind: item.kind, door: item.door, onSilence: item.onSilence, default: item.default, eligibleAt: decision.at, sources: item.sources };
  return JSON_FACTS.parse(JSON.parse(JSON.stringify(facts)));
}

function rowOf(ctx: SweepContext, item: OwnerItem, decision: Eligible, result: "would-resolve" | "resolved"): ByRecRow {
  const confidence = item.recommended?.confidence;
  return byRecRowSchema.parse({
    schema: BY_REC_ROW_SCHEMA,
    subject: { source: "deposit", id: item.id, summary: item.summary },
    recommendation: { answer: decision.answer, by: item.recommended?.by, rationale: decision.rationale, ...(confidence !== undefined && { confidence }) },
    openedAt: item.openedAt,
    resolvedAt: ctx.at.toISOString(),
    facts: factsOf(item, decision),
    mode: ctx.policy.mode,
    result,
    resolver: BY_REC_RESOLVER,
  });
}

async function appendRow(stateDir: string, row: ByRecRow): Promise<void> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await appendFile(path.join(stateDir, LOG_FILE), `${JSON.stringify(row)}\n`, { mode: 0o600 });
}

/** True only for the first call per deposit: the marker is created exclusively, so a restart never logs twice. */
async function firstShadow(stateDir: string, id: string): Promise<boolean> {
  const dir = path.join(stateDir, MARKERS_DIR);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const name = `deposit-${createHash("sha256").update(id).digest("hex").slice(0, 32)}.shadow`;
  try {
    await writeFile(path.join(dir, name), "", { flag: "wx", mode: 0o600 });
    return true;
  } catch (error) {
    if (errnoOf(error) === "EEXIST") return false;
    throw error;
  }
}

async function shadow(ctx: SweepContext, item: OwnerItem, decision: Eligible): Promise<DepositOutcome> {
  if (!(await firstShadow(ctx.stateDir, item.id))) return { id: item.id, result: "already" };
  await appendRow(ctx.stateDir, rowOf(ctx, item, decision, "would-resolve"));
  return { id: item.id, result: "would-resolve" };
}

const answerOf = (ctx: SweepContext, decision: Eligible): OwnerAnswer => ({ optionId: decision.answer, by: BY_REC_ANSWERER, at: ctx.at.toISOString() });

/** The answer file is the once-guard: an owner answer filed first, or an earlier sweep's, leaves this one unwritten. */
async function resolve(ctx: SweepContext, item: OwnerItem, decision: Eligible): Promise<DepositOutcome> {
  const answer = answerOf(ctx, decision);
  const { created } = await writeAnswer(ctx.sources.inbox.dir, item.id, answer);
  if (!created) return { id: item.id, result: "already" };
  await ctx.decisionLog?.record(item, answer);
  await appendRow(ctx.stateDir, rowOf(ctx, item, decision, "resolved"));
  return { id: item.id, result: "resolved" };
}

/**
 * Why a deposit in the owner's queue must still not be answered. The queue shows a lapsed deposit, and a withdrawal may
 * land after the queue was read, so both are checked here; a marker that cannot be read counts as withdrawn.
 */
async function closedReason(ctx: SweepContext, item: OwnerItem): Promise<string | undefined> {
  if (item.expiresAt !== undefined && Date.parse(item.expiresAt) <= ctx.at.getTime()) return "expired";
  try {
    return (await readWithdrawal(ctx.sources.inbox.dir, item.id)) === undefined ? undefined : "withdrawn";
  } catch {
    return "unreadable";
  }
}

/** `since` replaces the filing time in the decision, so time the deposit spent out of the queue never counts as silence. */
async function sweepItem(ctx: SweepContext, item: OwnerItem, since: string): Promise<DepositOutcome> {
  const closed = await closedReason(ctx, item);
  if (closed !== undefined) return { id: item.id, result: "skipped", reason: closed };
  const decision = byRecDecision({ ...byRecSubjectOfItem(item), openedAt: since }, ctx.at, ctx.policy);
  if (!decision.eligible) return { id: item.id, result: "skipped", reason: decision.reason };
  const excluded = await exclusionReason(item, answerOf(ctx, decision), ctx.humanOnly);
  if (excluded !== null) return { id: item.id, result: "skipped", reason: excluded };
  try {
    return await (ctx.policy.mode === "live" ? resolve(ctx, item, decision) : shadow(ctx, item, decision));
  } catch (error) {
    ctx.logger?.warn({ error, item: item.id }, "deposit by-rec sweep: the item failed");
    return { id: item.id, result: "failed" };
  }
}

interface QueueView {
  deposits: OwnerItem[];
  restores: ReadonlyMap<string, string>;
  gaps: string[];
}

/**
 * The deposits the owner's inbox shows, at the live heads. A row that merged several items is left to the owner: it
 * carries only the first item's facts, so the floor would not see the others'.
 */
async function ownerView({ sources }: DepositSweepOptions): Promise<QueueView> {
  try {
    const heads = liveHeads(await sources.shepherd.list("active"));
    const [{ flow, gaps }, restores] = await Promise.all([readFlow(sources, heads), readRestores(sources.inbox.dir)]);
    const deposits = flow.order.filter(({ sources: [first, ...merged] }) => first?.system === "deposit" && merged.length === 0);
    return { deposits, restores, gaps };
  } catch (error) {
    return { deposits: [], restores: new Map(), gaps: [`the owner's queue could not be read: ${error instanceof Error ? error.message : String(error)}`] };
  }
}

/** One pass over the deposits in the owner's queue; any gap in that queue ends the pass before a deposit is judged. */
export async function sweepDeposits(options: DepositSweepOptions): Promise<DepositSweepReport> {
  const { policy, gap } = await readPolicy(options.stateDir);
  if (policy.mode === "off") return { mode: policy.mode, outcomes: [], gaps: gap === undefined ? [] : [gap] };
  const ctx: SweepContext = { ...options, humanOnly: readOnce(options.humanOnly), policy, at: new Date((options.now ?? Date.now)()) };
  const view = await ownerView(options);
  if (view.gaps.length > 0) {
    options.logger?.warn({ gaps: view.gaps }, "deposit by-rec sweep: the owner's queue has gaps, so this pass was skipped");
    return { mode: policy.mode, outcomes: [], gaps: view.gaps };
  }
  const since = await visibleSince(options.stateDir, view.deposits, view.restores, ctx.at);
  const outcomes: DepositOutcome[] = [];
  for (const item of view.deposits) outcomes.push(await sweepItem(ctx, item, since.get(item.id) ?? ctx.at.toISOString()));
  return { mode: policy.mode, outcomes, gaps: [] };
}

/** Runs a minute after the start and then hourly; a pass still running when the next is due is not doubled. */
export function startDepositByRecSweep(options: DepositSweepOptions, intervalMs = HOUR_MS): { stop(): void } {
  let running = false;
  const pass = (): void => {
    if (running) return;
    running = true;
    sweepDeposits(options)
      .catch((error: unknown) => options.logger?.warn({ error }, "deposit by-rec sweep failed"))
      .finally(() => (running = false));
  };
  const timers = [setTimeout(pass, FIRST_PASS_MS), setInterval(pass, intervalMs)];
  for (const timer of timers) timer.unref();
  return { stop: () => timers.forEach((timer) => clearTimeout(timer)) };
}
