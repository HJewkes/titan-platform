import type { RepoSlug } from "@titan-design/github";
import type { StepRoute, WorkflowContext } from "@titan-design/workflow";
import { z } from "zod";
import type { StepDeclaration } from "../definition.js";
import { acknowledgeBrief, frozenDecision } from "../gate-brief.js";
import { codeRoute, step } from "../workflows/land.js";
import type { LandedPr } from "../workflows/land-landed.js";
import { GATE_DEMOTIONS, type GateDemotions } from "./auto-pass.js";
import { CleanupResult, runCleanup, type CleanupInput } from "./cleanup.js";
import { clearedOnGreen } from "./main-green-ack.js";
import { AfterStagesSchema, MainCiResult, SH_MAIN_CI_POLL_MS, SH_MAIN_CI_TIMEOUT_MS, readMainCi, type AfterStage, type MainCi, type MainCiInput } from "./main-ci-judge.js";
import { MAIN_LATE_STEPS, mainLateRoutes, noticeMain, readMainLate, recordedTimeoutGate } from "./main-ci-late.js";
import { MainCiReads } from "./main-ci-reads.js";
import { freezeAtNewestRed } from "./main-red-freeze.js";
import { rerunAlongsideFixer, rerunRedMain, type RerunInput } from "./main-rerun.js";
import { FixTaskResult, FreezeResult, MAIN_RED_STEPS, MAIN_RERUN_STEP, UnfreezeResult, mainRedFyi, mainRedRoutes, type MainRedAbout, type MainRedWiring, type RedInput, type EpisodeInput } from "./main-red.js";
import type { ShepherdDeps } from "./phases.js";
import { REDEPLOY_STEP, redeployStep } from "./redeploy.js";
import { STACK_LAND_STEPS, restackLanded, stackLandRoutes } from "./stack-land.js";
import { unlessThawed } from "./thawed-main-gates.js";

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
 * and may unfreeze the repo; red freezes it, files one fix task and spawns one fixer per episode. Then cleans up. An unread
 * main opens no gate: `lateMainCi` takes over, unless the run was recorded on the old gate or nothing ever reports on the
 * base branch. Runs no after stage.
 */
export async function shepherdMainCi(ctx: WorkflowContext, target: MergedTarget, after: readonly AfterStage[], fixer = false, demotions: GateDemotions = GATE_DEMOTIONS): Promise<MainCi> {
  await restackLanded(ctx, target);
  const result = await step(ctx, "sh-main-ci", { repo: target.repo, pr: target.pr, mergeSha: target.mergeSha, after, ...(target.landed && { baseRef: target.landed.baseRef }) }, MainCiResult);
  const run: MainRun = { ctx, target, fixer, demotions };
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
  demotions: GateDemotions;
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
async function actOnMain({ ctx, target, fixer, demotions }: MainRun, result: MainCi): Promise<void> {
  const red = { repo: target.repo, pr: target.pr, mergeSha: result.verdict === "red" ? (result.readSha ?? target.mergeSha) : target.mergeSha, runId: ctx.runId };
  if (result.verdict === "green") {
    await redeployStep(ctx, { repo: target.repo, pr: target.pr, mergeSha: target.mergeSha, ...(result.readSha !== undefined && { greenSha: result.readSha }) });
    await onMainGreen(ctx, red);
  }
  else if (result.verdict === "red") await onMainRed(ctx, red, fixer, result.detail, demotions);
  else if (result.unreported) return;
  else if (target.mergeSha !== "") await askOwner(ctx, "main-ci-timeout", `Main CI on ${target.repo} at merge ${target.mergeSha} (PR #${target.pr}) is not red, but unread: ${result.detail}. Acknowledge.`, { ...target, headline: `No completed main CI run on ${target.repo} contains the merge`, detail: result.detail });
  else await mainRedAck(ctx, demotions, `Main CI on ${target.repo} at merge ${target.mergeSha} (PR #${target.pr}) is ${result.verdict}: ${result.detail}.`, { ...target, headline: `Main CI on ${target.repo} is ${result.verdict}`, detail: result.detail });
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

/** A fixer is spawned at most once per episode, alongside Shepherd's one rerun, and never while a seat's fix PR is marked; a red while either exists goes to the owner instead. */
async function onMainRed(ctx: WorkflowContext, red: RedInput, fixer: boolean, detail: string, demotions: GateDemotions): Promise<void> {
  const where = `Main CI on ${red.repo} at merge ${red.mergeSha} (PR #${red.pr}) is red: ${detail}.`;
  const frozen = await step(ctx, "sh-freeze", red, FreezeResult);
  const episode = { ...red, episode: frozen.episode };
  if (frozen.state === "again") return askFrozen(ctx, "main-red-again", episode, `${where} The repo was already frozen with ${fixOf(frozen)} on task ${frozen.fixTask}. Stay frozen, or unfreeze?`);
  const unwired = { ...red, headline: `Main CI on ${red.repo} is red`, detail: `${detail}. No freeze store is wired.` };
  if (frozen.state === "unwired") return mainRedAck(ctx, demotions, `${where} No freeze store is wired.`, unwired);
  const filed = await step(ctx, "sh-file-fix-task", episode, FixTaskResult);
  if (filed.thawed) return;
  if (filed.task === null) return askFrozen(ctx, "main-frozen", episode, `${where} The repo is frozen; no fix task was filed: ${filed.detail}. ${NO_FIXER_EXIT}`);
  const [rerun, spawned] = await rerunAlongsideFixer(ctx, { ...episode, task: filed.task }, fixer);
  if (rerun.thawed) return;
  if (spawned.fixer === null && (spawned.fixPr ?? null) === null && !spawned.thawed) await askFrozen(ctx, "main-frozen", episode, `${where} The repo is frozen with fix task ${filed.task}; no fixer was spawned: ${spawned.detail}. ${NO_FIXER_EXIT}`);
}

const NO_FIXER_EXIT = "No PR is exempt from the freeze, so nothing Shepherd merges can clear it. Stay frozen until a green head on main thaws it, or unfreeze now?";

/** A green merge that leaves the repo frozen has no fixer left to clear it, so the owner decides. */
async function onMainGreen(ctx: WorkflowContext, red: RedInput): Promise<void> {
  const result = await step(ctx, "sh-unfreeze", red, UnfreezeResult);
  if (!result.frozen) return;
  const prompt = `Main CI on ${red.repo} at merge ${red.mergeSha} (PR #${red.pr}) is green, but the repo stays frozen: ${result.detail}. Only a later green head on main thaws it. Stay frozen, or unfreeze?`;
  await askFrozen(ctx, "main-frozen", { ...red, episode: result.episode }, prompt);
}

/** Every outcome that leaves the repo frozen with no live way out ends here, with the owner's release on offer until it thaws. */
async function askFrozen(ctx: WorkflowContext, gate: "main-red-again" | "main-frozen", red: EpisodeInput, prompt: string): Promise<void> {
  const { schema, brief } = frozenDecision({ repo: red.repo, mergeSha: red.mergeSha, situation: prompt });
  const answer = unlessThawed(gate, await ctx.assisted(gate, prompt, { schema, brief, recordCancel: true }), schema);
  if (answer === undefined) return;
  if (answer.mergeSha !== red.mergeSha) throw new Error(`${gate} answer names a different merge sha than ${red.mergeSha}`);
  if (answer.decision === "unfreeze") await step(ctx, "sh-thaw", red, z.looseObject({ thawed: z.boolean() }));
}

/** D13: the acknowledge-only main-red gate carried no decision, so with the demotion on it is an FYI record instead (TP-3697). */
const mainRedAck = (ctx: WorkflowContext, demotions: GateDemotions, situation: string, about: MainRedAbout): Promise<void> =>
  demotions.mainRed ? mainRedFyi(ctx, situation, about) : askOwner(ctx, "main-red", `${situation} Acknowledge.`, about);

/** Only main-ci-timeout takes the gone sweep's cancel as its answer, once a green main commit contains the merge. */
async function askOwner(ctx: WorkflowContext, stepId: string, prompt: string, about: { repo: string; mergeSha: string; headline: string; detail: string }): Promise<void> {
  const recordCancel = stepId === "main-ci-timeout";
  const answer = await ctx.assisted(stepId, prompt, { schema: OwnerAck, brief: acknowledgeBrief(about), recordCancel });
  if (recordCancel && clearedOnGreen(stepId, answer)) return;
  if (OwnerAck.parse(answer.data).mergeSha !== about.mergeSha) throw new Error(`${stepId} answer names a different merge sha than ${about.mergeSha}`);
}

/** Absent `mainRed` still routes every step: a red main then goes to the owner with nothing frozen. */
export function postMergeRoutes(deps: ShepherdDeps, mainRed?: MainRedWiring): StepRoute[] {
  const timing = { now: deps.now, sleep: deps.sleep, pollMs: deps.pollMs ?? SH_MAIN_CI_POLL_MS, timeoutMs: SH_MAIN_CI_TIMEOUT_MS };
  const mainReads = new MainCiReads(deps.port, deps.now, timing.pollMs).over(deps.port);
  return [
    codeRoute("sh-main-ci", deps.now, (input: MainCiInput, signal, clock) => readMainCi(mainReads, input, { ...timing, startedAt: clock.firstStartedAtMs }, signal)),
    ...mainLateRoutes(mainReads, deps, deps.exitNotice),
    codeRoute("sh-freeze", deps.now, (input: RedInput, signal) => freezeAtNewestRed(deps, mainRed, input, signal)),
    ...mainRedRoutes(deps, mainRed),
    codeRoute(MAIN_RERUN_STEP, deps.now, (input: RerunInput, signal) => rerunRedMain(deps, mainRed, input, signal)),
    ...stackLandRoutes(deps),
    codeRoute("sh-cleanup", deps.now, (input: CleanupInput, signal) => runCleanup(deps, input, signal)),
  ];
}
