import type { RepoSlug } from "@titan-design/github";
import type { StepRoute, WorkflowContext } from "@titan-design/workflow";
import { z } from "zod";
import { stepIdMatches, type StepDeclaration } from "../definition.js";
import { acknowledgeBrief } from "../gate-brief.js";
import { codeRoute, step } from "../workflows/land.js";
import type { LandedPr } from "../workflows/land-landed.js";
import { CleanupResult, runCleanup, type CleanupInput } from "./cleanup.js";
import { clearedOnGreen } from "./main-green-ack.js";
import { AfterStagesSchema, MainCiResult, SH_MAIN_CI_POLL_MS, SH_MAIN_CI_TIMEOUT_MS, readMainCi, type AfterStage, type MainCi, type MainCiInput } from "./main-ci-judge.js";
import { MAIN_LATE_STEPS, MAIN_NOTICE_STEP, mainLateRoutes, noticeMain, readMainLate, recordedTimeoutGate } from "./main-ci-late.js";
import { MainCiReads } from "./main-ci-reads.js";
import { freezeAtNewestRed } from "./main-red-freeze.js";
import { rerunAlongsideFixer, rerunRedMain, type RerunInput } from "./main-rerun.js";
import { FixTaskResult, FreezeResult, MAIN_RED_STEPS, MAIN_RERUN_STEP, UnfreezeResult, mainRedFyi, mainRedRoutes, type MainRedAbout, type MainRedWiring, type RedInput, type EpisodeInput, type Froze } from "./main-red.js";
import type { ShepherdDeps } from "./phases.js";
import { askFrozen, recordedGate } from "./recorded-main-gates.js";
import { REDEPLOY_STEP, redeployStep } from "./redeploy.js";
import { CLEAR_FIX_MARK_STEP, ClearMarkResult, clearSpentMark } from "./spent-fix-mark.js";
import { STACK_LAND_STEPS, restackLanded, stackLandRoutes } from "./stack-land.js";

export const POST_MERGE_STEPS: readonly StepDeclaration[] = [
  ...STACK_LAND_STEPS,
  { id: "sh-main-ci", kind: "dispatch" },
  { id: REDEPLOY_STEP, kind: "dispatch" },
  ...MAIN_RED_STEPS,
  ...MAIN_LATE_STEPS,
  { id: "main-red", kind: "assisted" },
  { id: "main-ci-timeout", kind: "assisted" },
  { id: "main-red-again", kind: "assisted" },
  { id: "main-frozen", kind: "assisted" },
  { id: "after-stages", kind: "assisted" },
  { id: "sh-cleanup", kind: "dispatch" },
];

/** The stage list is an untrusted param: anything unreadable is refused, so it can only make the run stricter. */
export function afterStages(ctx: WorkflowContext): AfterStage[] {
  const raw = ctx.param("after");
  return raw === undefined ? [] : AfterStagesSchema.parse(JSON.parse(raw));
}

interface MergedTarget {
  repo: RepoSlug;
  pr: number;
  mergeSha: string;
  /** What the run's own merge step read of the PR; absent for a PR merged elsewhere, so each step reads the PR instead. */
  landed?: LandedPr;
  /** Set only when the run's own merge write landed; a stacked child is restacked only after it. */
  own?: true;
}

const OwnerAck = z.object({ decision: z.literal("acknowledged"), mergeSha: z.string() });

/**
 * Reads main CI on the merge commit once and records it. Green redeploys the factory when the merge is into its own repo,
 * and may unfreeze the repo; red freezes it, files one fix task per red sha and spawns one fixer per episode. Then cleans up.
 * No outcome asks the owner about main: the seat is told, and `lateMainCi` takes over an unread main. Only a run recorded on
 * one of the old gates replays it. A base branch nothing ever reports on needs neither. Runs no after stage.
 */
export async function shepherdMainCi(ctx: WorkflowContext, target: MergedTarget, after: readonly AfterStage[], fixer = false): Promise<MainCi> {
  await restackLanded(ctx, target);
  const result = await step(ctx, "sh-main-ci", { repo: target.repo, pr: target.pr, mergeSha: target.mergeSha, after, ...(target.landed && { baseRef: target.landed.baseRef }) }, MainCiResult);
  const run: MainRun = { ctx, target, fixer };
  if (result.verdict === "none" && target.mergeSha !== "" && !result.unreported && !recordedTimeoutGate(ctx)) return lateMainCi(run, result);
  await actOnMain(run, result);
  await askAfterStages(run, result.after);
  await step(ctx, "sh-cleanup", cleanupInput(ctx, target), CleanupResult);
  return result;
}

interface MainRun {
  ctx: WorkflowContext;
  target: MergedTarget;
  fixer: boolean;
}

/**
 * An unread main is no decision for anyone (TP-2400 b): the seat is told, the run cleans up, and main is judged again for
 * a day. A late green or red then takes the same way the first read would have; a main still unread is only recorded.
 */
async function lateMainCi(run: MainRun, unread: MainCi): Promise<MainCi> {
  const { ctx, target } = run;
  await noticeMain(ctx, target, "unread", unread.detail);
  await step(ctx, "sh-cleanup", cleanupInput(ctx, target), CleanupResult);
  const late = await readMainLate(ctx, target, unread.after);
  if (late.verdict === "red") await noticeMain(ctx, target, "late-red", late.detail);
  if (late.verdict !== "none") await actOnMain(run, late);
  await askAfterStages(run, unread.after);
  return late;
}

/** Green redeploys and may unfreeze; red freezes; a main nothing reports on needs nothing. Otherwise only a run recorded on main-ci-timeout, or a merge with no sha, gets here unread. */
async function actOnMain({ ctx, target, fixer }: MainRun, result: MainCi): Promise<void> {
  const red = { repo: target.repo, pr: target.pr, mergeSha: result.verdict === "red" ? (result.readSha ?? target.mergeSha) : target.mergeSha, runId: ctx.runId };
  if (result.verdict === "green") {
    await redeployStep(ctx, { repo: target.repo, pr: target.pr, mergeSha: target.mergeSha, ...(result.readSha !== undefined && { greenSha: result.readSha }) });
    await onMainGreen(ctx, red);
  }
  else if (result.verdict === "red") await onMainRed(ctx, red, fixer, result.detail);
  else if (!result.unreported) await actOnUnread(ctx, target, result);
}

async function actOnUnread(ctx: WorkflowContext, target: MergedTarget, { verdict, detail }: MainCi): Promise<void> {
  const where = `Main CI on ${target.repo} at merge ${target.mergeSha} (PR #${target.pr}) is`;
  if (target.mergeSha === "") return mainUnfrozen(ctx, `${where} ${verdict}: ${detail}.`, { ...target, headline: `Main CI on ${target.repo} is ${verdict}`, detail });
  const about = { ...target, headline: `No completed main CI run on ${target.repo} contains the merge`, detail };
  await askOwner(ctx, "main-ci-timeout", `${where} not red, but unread: ${detail}. Acknowledge.`, about);
}

async function askAfterStages({ ctx, target }: MainRun, after: readonly AfterStage[]): Promise<void> {
  if (after.length > 0) await askOwner(ctx, "after-stages", `PR #${target.pr} in ${target.repo} merged as ${target.mergeSha} with after stages [${after.join(", ")}]. Shepherd runs none of them; do them by hand, then acknowledge.`, { ...target, headline: `PR #${target.pr} in ${target.repo} merged with after stages`, detail: `Do by hand: ${after.join(", ")}.` });
}

/** A merge that named no merge sha leaves cleanup to read the PR, so the task still cites the sha GitHub reports. */
function cleanupInput(ctx: WorkflowContext, target: MergedTarget): CleanupInput {
  const input = { repo: target.repo, pr: target.pr, runId: ctx.runId };
  if (target.landed === undefined || target.mergeSha === "") return input;
  const { baseRef, headRef, headRepo, headSha } = target.landed;
  return { ...input, merged: { baseRef, headRef, headRepo, headSha, mergeSha: target.mergeSha } };
}

function fixOf(frozen: z.infer<typeof FreezeResult>): string {
  const pr = frozen.fixPr ?? null;
  return pr !== null ? `fix PR #${pr}` : `fixer ${frozen.fixer}`;
}

const NO_FIXER_EXIT = "No PR is exempt from the freeze, so nothing Shepherd merges can clear it. Stay frozen until a green head on main thaws it, or unfreeze now?";

/** A fixer is spawned at most once per episode, alongside Shepherd's one rerun, and never while a seat's fix PR is marked; a red while either exists goes to the seat instead. */
async function onMainRed(ctx: WorkflowContext, red: RedInput, fixer: boolean, detail: string): Promise<void> {
  const where = `Main CI on ${red.repo} at merge ${red.mergeSha} (PR #${red.pr}) is red: ${detail}.`;
  const frozen = await step(ctx, "sh-freeze", red, FreezeResult);
  const episode = { ...red, episode: frozen.episode };
  if (frozen.state === "again") return onRedAgain(ctx, episode, frozen, where, detail);
  const unwired = { ...red, headline: `Main CI on ${red.repo} is red`, detail: `${detail}. No freeze store is wired.` };
  if (frozen.state === "unwired") return mainUnfrozen(ctx, `${where} No freeze store is wired.`, unwired);
  const filed = await step(ctx, "sh-file-fix-task", episode, FixTaskResult);
  if (filed.thawed) return;
  if (filed.task === null) {
    const why = `no fix task was filed: ${filed.detail}`;
    const prompt = `${where} The repo is frozen; ${why}. ${NO_FIXER_EXIT}`;
    return noWayOut(ctx, "no-fixer", episode, { prompt, detail: `${detail}; ${why}` });
  }
  const [rerun, spawned] = await rerunAlongsideFixer(ctx, { ...episode, task: filed.task }, fixer);
  if (rerun.thawed || spawned.thawed || spawned.fixer !== null || (spawned.fixPr ?? null) !== null) return;
  const why = `no fixer was spawned: ${spawned.detail}`;
  const prompt = `${where} The repo is frozen with fix task ${filed.task}; ${why}. ${NO_FIXER_EXIT}`;
  await noWayOut(ctx, "no-fixer", episode, { prompt, detail: `${detail}; ${why}`, task: filed.redTask ?? filed.task });
}

/** The episode's one fix did not hold or is still under way, so this red gets its own task, and the seat a free mark for the next fix. */
async function onRedAgain(ctx: WorkflowContext, red: EpisodeInput, frozen: Froze, where: string, detail: string): Promise<void> {
  const prompt = `${where} The repo was already frozen with ${fixOf(frozen)} on task ${frozen.fixTask}. Stay frozen, or unfreeze?`;
  if (recordedGate(ctx, "main-red-again")) return askFrozen(ctx, "main-red-again", red, prompt);
  const filed = await step(ctx, "sh-file-fix-task", red, FixTaskResult);
  if (filed.thawed) return;
  const cleared = await step(ctx, CLEAR_FIX_MARK_STEP, red, ClearMarkResult);
  if (cleared.thawed) return;
  const read = `${detail}; the freeze had ${fixOf(frozen)}; fix task: ${filed.detail}; ${cleared.detail}`;
  await noticeMain(ctx, red, "red-again", read, { episode: red.episode, task: filed.redTask ?? filed.task, fixPr: cleared.marked });
}

/** A green merge that leaves the repo frozen has no fixer left to clear it, so the seat is told; the freeze sweep thaws it. */
async function onMainGreen(ctx: WorkflowContext, red: RedInput): Promise<void> {
  const result = await step(ctx, "sh-unfreeze", red, UnfreezeResult);
  if (!result.frozen) return;
  const prompt = `Main CI on ${red.repo} at merge ${red.mergeSha} (PR #${red.pr}) is green, but the repo stays frozen: ${result.detail}. Only a later green head on main thaws it. Stay frozen, or unfreeze?`;
  await noWayOut(ctx, "still-frozen", { ...red, episode: result.episode }, { prompt, detail: result.detail });
}

/** The repo is frozen and this run has nothing left that ends it: the seat hears the way out, where the owner was once asked (`prompt`). */
async function noWayOut(ctx: WorkflowContext, kind: "no-fixer" | "still-frozen", red: EpisodeInput, { prompt, detail, task }: { prompt: string; detail: string; task?: string }): Promise<void> {
  if (recordedGate(ctx, "main-frozen")) return askFrozen(ctx, "main-frozen", red, prompt);
  await noticeMain(ctx, red, kind, detail, { episode: red.episode, task });
}

/**
 * D13 (TP-3697): a red or unread main with no freeze path is an FYI record, and the seat is told. A run that went past
 * here before the notice existed replays without it.
 */
async function mainUnfrozen(ctx: WorkflowContext, situation: string, about: MainRedAbout): Promise<void> {
  if (recordedGate(ctx, "main-red")) return askOwner(ctx, "main-red", `${situation} Acknowledge.`, about);
  await mainRedFyi(ctx, situation, about);
  const recorded = ctx.historyNext() ?? ctx.resumedGate();
  if (recorded === undefined || stepIdMatches(MAIN_NOTICE_STEP, recorded)) await noticeMain(ctx, about, "unfrozen", about.detail);
}

/** Only main-ci-timeout takes the gone sweep's cancel as its answer, once a green main commit contains the merge. */
async function askOwner(ctx: WorkflowContext, stepId: string, prompt: string, about: { repo: string; mergeSha: string; headline: string; detail: string }): Promise<void> {
  const recordCancel = stepId === "main-ci-timeout";
  const answer = await ctx.assisted(stepId, prompt, { schema: OwnerAck, brief: acknowledgeBrief(about), recordCancel });
  if (recordCancel && clearedOnGreen(stepId, answer)) return;
  if (OwnerAck.parse(answer.data).mergeSha !== about.mergeSha) throw new Error(`${stepId} answer names a different merge sha than ${about.mergeSha}`);
}

/** Absent `mainRed` still routes every step: a red main then goes to the seat with nothing frozen. */
export function postMergeRoutes(deps: ShepherdDeps, mainRed?: MainRedWiring): StepRoute[] {
  const timing = { now: deps.now, sleep: deps.sleep, pollMs: deps.pollMs ?? SH_MAIN_CI_POLL_MS, timeoutMs: SH_MAIN_CI_TIMEOUT_MS };
  const mainReads = new MainCiReads(deps.port, deps.now, timing.pollMs).over(deps.port);
  return [
    codeRoute("sh-main-ci", deps.now, (input: MainCiInput, signal, clock) => readMainCi(mainReads, input, { ...timing, startedAt: clock.firstStartedAtMs }, signal)),
    ...mainLateRoutes(mainReads, deps, deps.exitNotice),
    codeRoute("sh-freeze", deps.now, (input: RedInput, signal) => freezeAtNewestRed(deps, mainRed, input, signal)),
    ...mainRedRoutes(deps, mainRed),
    codeRoute(CLEAR_FIX_MARK_STEP, deps.now, (input: EpisodeInput, signal) => clearSpentMark(deps, mainRed, input, signal)),
    codeRoute(MAIN_RERUN_STEP, deps.now, (input: RerunInput, signal) => rerunRedMain(deps, mainRed, input, signal)),
    ...stackLandRoutes(deps),
    codeRoute("sh-cleanup", deps.now, (input: CleanupInput, signal) => runCleanup(deps, input, signal)),
  ];
}
