import type { GateRecord } from "@titan-design/hitl";
import type { StepResult, WorkflowRun } from "@titan-design/workflow";
import { z } from "zod";
import { stepOf } from "../coordinator-evidence.js";
import { stepIdMatches } from "../definition.js";
import { attestedField } from "./attest-field.js";
import { HEAD } from "./await-verdict.js";
import { autoPassField } from "./auto-pass.js";
import { heldView, holdWait, waitsOnHold } from "./hold-view.js";
import type { ShepherdEvent } from "./events.js";
import { ciTimeoutEntry, numberedTimeouts } from "./ci-timeout-entry.js";
import { g10UnreviewedStall, type HoldWait } from "./g10-unreviewed-stall.js";
import { ciWaitHead } from "../workflows/ci-wait-head.js";
import { CiSnapshotResult } from "../workflows/land-steps.js";
import { liveLastNone, noneReasonOf } from "./none-reason.js";
import { MAX_NOT_STARTED_REVIEWS, notStartedStreak, reviewerName } from "./review-steps.js";
import { ciWaitRunning, diagnosisWait, leadingWait, nextAction, type WaitContext } from "./view-waits.js";
import { MERGE_EVIDENCE_STEP } from "./merge-facts.js";
import { TERMINAL_PHASE, endedAt, runOutcome } from "./run-end.js";
import { stageSpans } from "./stage-times.js";
import { stepPhase, type Phase } from "./step-phase.js";
import { RiskTierSchema, TimelineEntrySchema, WAKE_KINDS, WAKE_MODES, WatchRowSchema, type TimelineEntry, type WatchRow } from "./view-schema.js";
import { PHASE_STALL_LIMIT_MS } from "./phase-limits.js";
import type { Registration } from "./store.js";
import type { TrainHolder } from "./train.js";
import type { WakeInput, WakeStepResult } from "./wake.js";

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
/** Resolves to the list only when it names exactly the members of wake.ts's union, so a kind or mode added there fails the build here. */
type Tied<List extends readonly string[], Union extends string> = [Same<List[number], Union>] extends [true] ? List : never;
WAKE_KINDS satisfies Tied<typeof WAKE_KINDS, WakeInput["kind"]>;
WAKE_MODES satisfies Tied<typeof WAKE_MODES, Extract<WakeStepResult, { kind: "woken" }>["mode"]>;

export { PhaseSchema, stepPhase, type Phase } from "./step-phase.js";

const RiskTierRecord = z.looseObject({ result: z.looseObject({ record: z.looseObject({ riskTier: RiskTierSchema }) }) });

/** The tier the newest merge evidence at `head` recorded; evidence from before the field, or at another head, gives none. */
function riskTierAt(steps: readonly StepResult[], head: string | null): { riskTier?: z.infer<typeof RiskTierSchema> } {
  if (head === null) return {};
  const evidence = steps.filter((result) => result.stepId === `${MERGE_EVIDENCE_STEP}:${head}`).at(-1);
  const parsed = RiskTierRecord.safeParse(evidence?.data);
  return parsed.success ? { riskTier: parsed.data.result.record.riskTier } : {};
}

export const PrTimelineSchema = z.object({ row: WatchRowSchema, entries: z.array(TimelineEntrySchema) });
export type PrTimeline = z.infer<typeof PrTimelineSchema>;

/** Completed step results, oldest first. */
function completedSteps(run: WorkflowRun): StepResult[] {
  return Object.values(run.stepResults).sort((a, b) => a.completedAt.localeCompare(b.completedAt));
}

function runPhase(run: WorkflowRun, steps: readonly StepResult[]): Phase {
  const terminal = TERMINAL_PHASE[run.status] ?? (endedAt(run, steps) === undefined ? undefined : "done");
  const current = run.currentStep ?? steps.at(-1)?.stepId;
  return terminal ?? (current === undefined ? (run.params.pr === undefined ? "awaiting-pr" : "ci") : stepPhase(current));
}

function headOf(result: StepResult): string | undefined {
  const data = result.data as { headSha?: unknown; result?: { headSha?: unknown } } | undefined;
  const head = data?.headSha ?? data?.result?.headSha;
  return typeof head === "string" ? head : undefined;
}

function phaseSince(run: WorkflowRun, steps: readonly StepResult[], phase: Phase): string {
  const ended = endedAt(run, steps);
  if (ended !== undefined) return ended;
  const previous = steps.filter((result) => stepPhase(result.stepId) !== phase).at(-1);
  return previous?.completedAt ?? run.startedAt;
}

interface RowInput {
  registration: Registration;
  run: WorkflowRun;
  /** The gate the run waits on now; its step is read from the gate id, because the run's current step can name an older step. */
  pending?: { gate: GateRecord };
  /** The run holding the repo's merge train, if any. */
  train?: TrainHolder;
  /** The clock the stall limits read; defaults to the wall clock. */
  now?: Date;
}

const MINUTE = 60_000;

function overstayReason(phase: Phase, since: string, now: Date): string | undefined {
  const limit = PHASE_STALL_LIMIT_MS[phase];
  const elapsed = now.getTime() - Date.parse(since);
  return limit !== undefined && elapsed > limit ? `${Math.floor(elapsed / MINUTE)} min in ${phase}, over the ${limit / MINUTE} min limit` : undefined;
}

/** A merge waiting on a hold waits on a person by design, so only the phase limit is skipped for it. */
function stallReason(run: WorkflowRun, steps: readonly StepResult[], phase: Phase, since: string, now: Date, wait: HoldWait): string | undefined {
  if (run.status === "failed" || run.status === "recovery_required") return run.error ?? run.status;
  const streak = notStartedStreak(steps);
  if (streak >= MAX_NOT_STARTED_REVIEWS) return `${streak} review dispatches in a row started no reviewer`;
  return g10UnreviewedStall(run, wait, since, now, liveLastNone(run, steps)?.text) ?? (wait.holding ? undefined : overstayReason(phase, since, now));
}

const asStalled = (reason: string | undefined): WatchRow["stalled"] => (reason === undefined ? null : { reason });

/** The stage of the phase the run is in now and its age; a merge waiting on a hold is in `hold`, not `land`. */
function liveStage(run: WorkflowRun, steps: readonly StepResult[], phase: Phase, holding: boolean, now: Date): WatchRow["stage"] {
  if (endedAt(run, steps) !== undefined) return null;
  const open = stageSpans(steps, run.startedAt, { phase, at: now.getTime() }).find((span) => span.open);
  if (open === undefined) return null;
  return { name: holding ? "hold" : open.stage, minutes: Math.floor((open.endedAt - open.startedAt) / MINUTE) };
}

/**
 * A running ci-wait judges only the head it read itself, noted in memory per read; until its first read in this serve
 * (a restarted step, or reads that keep failing) the head is unknown, and an older step's head is not the one it judges (TP-4767).
 */
function rowHead(run: WorkflowRun, steps: readonly StepResult[], { repo, pr }: Registration): string | null {
  if (ciWaitRunning(run)) return ciWaitHead(run.currentStep, repo, pr) ?? null;
  return steps.map(headOf).filter((head) => head !== undefined).at(-1) ?? null;
}

function rowWait({ registration, run, pending, train }: Omit<RowInput, "now">, { steps, phase, headSha }: Omit<WaitContext, "run" | "pending">, holding: boolean): string {
  const leading = leadingWait({ run, steps, phase, headSha, pending });
  if (leading !== undefined) return leading;
  if (holding) return holdWait(registration, headSha);
  const behind = train?.runId === run.id ? undefined : train;
  return diagnosisWait(run, steps, pending) ?? nextAction(phase, headSha, pending?.gate, pending && stepOf(pending.gate.id), registration, behind);
}

/** One watch-list row; a failed run, a review the broker keeps refusing, or a phase past its limit reads as stalled. */
export function watchRow({ registration, run, pending, train, now = new Date() }: RowInput): WatchRow {
  const steps = completedSteps(run);
  const headSha = rowHead(run, steps, registration);
  const phase = runPhase(run, steps);
  const held = heldView(registration);
  const holding = phase === "merging" && waitsOnHold(run, held, headSha);
  const since = phaseSince(run, steps, phase);
  return {
    repo: registration.repo,
    pr: registration.pr,
    branch: registration.branch ?? run.params.branch ?? "",
    runId: run.id,
    task: registration.task,
    ...(registration.policy.ownerGateReason !== undefined && { ownerGateReason: registration.policy.ownerGateReason }),
    phase,
    headSha,
    phaseSince: since,
    nextAction: rowWait({ registration, run, pending, train }, { steps, phase, headSha }, holding),
    pendingGate: pending ? { gateId: pending.gate.id, stepId: stepOf(pending.gate.id), since: pending.gate.createdAt } : null,
    held,
    stalled: asStalled(stallReason(run, steps, phase, since, now, { registration, headSha, holding })),
    outcome: runOutcome(steps),
    stage: liveStage(run, steps, phase, holding, now),
    totalMinutes: Math.floor(((endedAt(run, steps) === undefined ? now.getTime() : Date.parse(since)) - Date.parse(run.startedAt)) / MINUTE),
    implementer: registration.implementer || null,
    slice: registration.slice ?? null,
    reviewer: reviewerName(steps),
    lastNone: liveLastNone(run, steps), ...autoPassField(steps), ...attestedField(steps), ...riskTierAt(steps, headSha),
  };
}

/** Step entries in completion order, a running step last, every gate the run opened at its creation time, and every hold, release, freeze and thaw at its time. */
export function timelineEntries(run: WorkflowRun, gates: readonly GateRecord[], events: readonly ShepherdEvent[] = []): TimelineEntry[] {
  const done = completedSteps(run).map((result) => ({ at: result.completedAt, entry: stepEntry(result) }));
  const running = Object.values(run.activeSteps).map((active) => ({
    at: active.startedAt,
    entry: { kind: "step", stepId: active.stepId, iteration: 0, startedAt: active.startedAt, completedAt: null, signal: null, status: "running" } satisfies TimelineEntry,
  }));
  const opened = gates.map((gate) => ({ at: gate.createdAt, entry: gateEntry(gate) }));
  const changes = events.map((event) => ({ at: event.at, entry: eventEntry(event) }));
  return numberedTimeouts([...done, ...running, ...opened, ...changes].sort((a, b) => a.at.localeCompare(b.at)).map(({ entry }) => entry));
}

function stepEntry(result: StepResult): TimelineEntry {
  const payload = (result.data as { result?: unknown } | undefined)?.result;
  const ci = stepPhase(result.stepId) === "ci" ? CiSnapshotResult.safeParse(payload) : undefined;
  if (ci?.success && ci.data.timedOut) return ciTimeoutEntry(result, ci.data.headSha, ci.data.timedOut);
  if (ci?.success) return { kind: "ci", stepId: result.stepId, headSha: ci.data.headSha, conclusion: ci.data.verdict, runUrl: null };
  const recorded = recordedEntry(result.stepId, payload);
  if (recorded !== undefined) return recorded;
  return { kind: "step", stepId: result.stepId, iteration: result.iteration, startedAt: null, completedAt: result.completedAt, signal: result.signal, status: "done", ...refusedRelease(result.stepId, payload) };
}

const LocatorRecord = z.looseObject({
  source: z.looseObject({ path: z.string() }),
  evidence: z.looseObject({ line: z.looseObject({ byteOffset: z.number(), byteLength: z.number() }) }),
});
const VerdictRecord = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("verdict"), verdict: z.enum(["MERGE", "FIX_FIRST"]), head: z.string(), locator: z.unknown(), reviewer: z.looseObject({ agentId: z.string() }) }),
  z.looseObject({ kind: z.literal("none"), seatHeld: z.looseObject({ reviewer: z.looseObject({ agentId: z.string() }) }).optional().catch(undefined) }),
]);
const WakeRecord = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("woken"), agent: z.string(), mode: z.enum(WAKE_MODES).optional(), sessionId: z.string().optional() }),
  z.looseObject({ kind: z.literal("unhandled"), reason: z.string().optional(), held: z.unknown().optional() }),
]);
const FixFirstRecord = z.looseObject({ fixFirst: z.number().int().positive() });
const DecisionRecord = z.looseObject({
  ...{ released: z.literal(true), head: z.string(), rule: z.string(), reviewerProfile: z.string() },
  verdict: z.looseObject({ reviewer: z.looseObject({ agentId: z.string() }) }),
});

/** A verdict or wake step whose record parses gets its own entry; anything else stays a plain step. */
function recordedEntry(stepId: string, payload: unknown): TimelineEntry | undefined {
  if (stepIdMatches("sh-await-verdict", stepId) || stepIdMatches("sh-seat-recheck", stepId)) return verdictEntry(stepId, payload);
  if (stepIdMatches("sh-wake-implementer", stepId)) return wakeEntry(stepId, payload);
  if (stepIdMatches("sh-g10-release", stepId)) return decisionEntry(stepId, payload);
  if (stepIdMatches("sh-wake-fix-first", stepId) && FixFirstRecord.safeParse(payload).success) {
    return { kind: "wake", stepId, request: "review", outcome: null, agent: null, mode: null, sessionId: null };
  }
  return undefined;
}

function verdictEntry(stepId: string, payload: unknown): TimelineEntry | undefined {
  const parsed = VerdictRecord.safeParse(payload);
  if (!parsed.success) return undefined;
  const none = { kind: "verdict", stepId, verdict: "none", headSha: null, locator: null, reviewer: null, note: null } as const;
  if (parsed.data.kind === "none") {
    const reviewer = parsed.data.seatHeld?.reviewer.agentId ?? null;
    return { ...none, headSha: stepHead(stepId), reviewer, note: noneReasonOf(stepId, payload)?.text ?? null };
  }
  const { verdict, head, reviewer } = parsed.data;
  return { ...none, verdict, headSha: head, locator: locatorView(parsed.data.locator), reviewer: reviewer.agentId };
}

/** The head a verdict step id names; an older id shape with no full sha gives none. */
function stepHead(stepId: string): string | null {
  const head = stepId.split(":")[1];
  return head !== undefined && HEAD.test(head) ? head : null;
}

/** The transcript path and the byte span of the verdict's line; an external review's locator has neither. */
function locatorView(raw: unknown): { path: string; start: number; end: number } | null {
  const parsed = LocatorRecord.safeParse(raw);
  if (!parsed.success) return null;
  const { byteOffset, byteLength } = parsed.data.evidence.line;
  return { path: parsed.data.source.path, start: byteOffset, end: byteOffset + byteLength };
}

function wakeEntry(stepId: string, payload: unknown): TimelineEntry | undefined {
  const parsed = WakeRecord.safeParse(payload);
  if (!parsed.success) return undefined;
  const unhandled = { kind: "wake", stepId, request: null, outcome: "unhandled", agent: null, mode: null, sessionId: null } as const;
  if (parsed.data.kind === "unhandled") return parsed.data.held === undefined || parsed.data.reason === undefined ? unhandled : { ...unhandled, held: parsed.data.reason };
  return { ...unhandled, outcome: "woken", agent: parsed.data.agent, mode: parsed.data.mode ?? null, sessionId: parsed.data.sessionId ?? null };
}

const RefusalRecord = z.looseObject({ released: z.literal(false), wouldRelease: z.boolean().optional(), refused: z.string().optional() });

/** A release step that lifted nothing, which `done` hid (TP-7057); a record from before refusals had reasons names none. */
function refusedRelease(stepId: string, payload: unknown): { status: "refused"; note?: string } | undefined {
  const refusal = stepIdMatches("sh-g10-release", stepId) || stepIdMatches("sh-g10-owner-release", stepId) ? RefusalRecord.safeParse(payload).data : undefined;
  if (refusal === undefined) return undefined;
  return { status: "refused", ...(refusal.refused !== undefined && { note: refusal.refused }) };
}

/** A release that recorded its rule; a refusal, or a two-MERGE release with its own refs, stays a plain step. */
function decisionEntry(stepId: string, payload: unknown): TimelineEntry | undefined {
  const parsed = DecisionRecord.safeParse(payload);
  if (!parsed.success) return undefined;
  const { rule, head, reviewerProfile, verdict } = parsed.data;
  return { kind: "decision", stepId, rule, head, reviewer: verdict.reviewer.agentId, profile: reviewerProfile };
}

function eventEntry({ kind, reason, actor, at, headSha }: ShepherdEvent): TimelineEntry {
  return { kind: "event", event: kind, reason, actor, at, headSha };
}

function gateEntry(gate: GateRecord): TimelineEntry {
  const stepId = gate.id.slice(gate.id.indexOf("/") + 1);
  const resolvedBy = gate.resolvedBy === undefined ? null : `${gate.resolvedBy.class}:${gate.resolvedBy.id}`;
  return { kind: "gate", stepId, gateId: gate.id, status: gate.status, createdAt: gate.createdAt, resolvedAt: gate.resolvedAt ?? null, resolvedBy };
}
