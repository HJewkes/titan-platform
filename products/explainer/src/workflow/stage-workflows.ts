import path from "node:path";
import { codeRecordRoute, codeStep, type StepRoute, type WorkflowFn } from "@titan-design/workflow";
import { z } from "zod";
import type { BeatWorker, LayerRepairer } from "../build/beat-worker.js";
import type { LayerTextCheck } from "../build/layer-text.js";
import { L0_CHECKS, type L0Check } from "../eval-l0.js";
import { runResolveStage } from "../resolve-stage.js";
import type { ArtifactStore } from "./artifacts.js";
import { runAuditionStage } from "./audition-stage.js";
import { runGatherStage } from "./gather-stage.js";
import { buildCustomLayers, LAYER_STEP_IDS, layerRoutes } from "./layer-build.js";
import { runEvalStage, runRewriteStage, runScriptStage, StageFailure, type HarnessFor, type ModelStageInput, type RunnerFor } from "./model-stages.js";
import { addUsage, NO_USAGE, StageRecordSchema, stepUsage, type CachedStage, type StageName, type StageOutcome, type StageRecord } from "./records.js";
import type { GatherDeps } from "./run-gather.js";
import { runPaths, writeJson } from "./run-dir.js";
import { BODY_STEP, CHECKS_STEP } from "./stage-cache.js";
import { failedGates, runJudgedChecks, runStageChecks, type CheckJudge } from "./stage-checks.js";
import { StageSpecSchema, type StageSpec } from "./stage-spec.js";
import { kokoroEngine } from "./tts-engine.js";
import { runTtsStage, type TtsEngine } from "./tts-stage.js";
import type { FfmpegExec } from "../contact-sheet-render.js";
import { ffmpegMedia, runSheetsStage, type MediaExec } from "./sheets-stage.js";
import { chromiumQaEngine, type QaEngine } from "../qa/qa-engine.js";
import { runQaStage } from "../qa/qa-stage.js";
import { readPlate } from "../render/plate-artifact.js";
import { defaultRenderEngine, renderSpillDir, runRenderStage, type RenderEngine } from "../render/render-stage.js";
import type { TimingProfile } from "../qa/timing-gates.js";

interface BodyDeps {
  dataDir: string;
  store: ArtifactStore;
  runnerFor?: RunnerFor;
  harnessFor?: HarnessFor;
  /** The L0 checks the script, rewrite and eval stages run; all of them by default. */
  evalChecks?: readonly L0Check[];
  signal?: AbortSignal;
  now?: () => Date;
  ttsEngine?: () => Promise<TtsEngine>;
  /** The gather stage's outside world; gh, the transcript roots, the task list and git by default. */
  gather?: GatherDeps;
  /** The sheets stage's ffprobe and ffmpeg; the host's own by default. */
  media?: MediaExec;
  /** The sheets stage's contact-sheet ffmpeg; the host's own by default. */
  ffmpeg?: FfmpegExec;
  /** The qa stage's browser and ffprobe; real Chromium and the host's ffprobe by default. */
  qaEngine?: QaEngine;
  /** The render stage's page build and capture; the composition page and Chromium by default. */
  renderEngine?: RenderEngine;
  /** The qa stage's timing thresholds in place of the spec's; the type profile's by default. */
  qaTiming?: TimingProfile;
}

/** One `explainer.<stage>` run: the stage body on the spec it was started with, resolve's custom-layer builds, then the stage's checks over its artifacts. */
export const stageWorkflow = (): WorkflowFn => async (ctx) => {
  const spec = StageSpecSchema.parse(JSON.parse(ctx.param("spec") ?? "{}"));
  const body = await codeStep(ctx, `${BODY_STEP}:${spec.stage}`, spec, StageRecordSchema);
  const built = spec.stage === "resolve" ? await buildCustomLayers(ctx, spec, body) : body;
  await codeStep(ctx, `${CHECKS_STEP}:${spec.stage}`, { spec, body: built }, StageRecordSchema);
};

async function runBody(spec: StageSpec, input: ModelStageInput, deps: BodyDeps): Promise<StageOutcome> {
  const { config, stage } = spec;
  if (stage === "gather") {
    if (!config.gather) throw new Error("gather stage spec has no gather request");
    return runGatherStage(config.gather, input, deps.dataDir, deps.gather);
  }
  if (stage === "audition") return runAuditionBody(config, input, deps);
  if (stage === "script") return runScriptBody(config, input, deps);
  if (stage === "rewrite") {
    if (!config.judge || config.rounds === undefined) throw new Error("rewrite stage spec has no judge or rounds");
    return runRewriteStage(input, { judge: config.judge, rounds: config.rounds, ...(deps.harnessFor ? { harnessFor: deps.harnessFor } : {}) });
  }
  if (stage === "resolve") {
    if (!config.doctrine) throw new Error("resolve stage spec has no doctrine sha");
    return runResolveStage(input, { doctrine: config.doctrine });
  }
  if (stage === "eval") {
    if (!config.judge) throw new Error("eval stage spec has no judge");
    return runEvalStage(input, { judge: config.judge, ...(deps.harnessFor ? { harnessFor: deps.harnessFor } : {}) }, deps.evalChecks);
  }
  if (stage === "tts") return runTtsBody(config, input, deps);
  if (stage === "sheets") return runSheetsBody(config, input, deps);
  if (stage === "qa") return runQaBody(config, input, deps);
  return runRenderBody(spec, input, deps);
}

/** Render runs qa's gate rows after encode on the qa stage's engine, type and timing, so it refuses what qa would fail. */
function runRenderBody({ config, steps }: StageSpec, input: ModelStageInput, deps: BodyDeps): Promise<StageOutcome> {
  if (!config.render) throw new Error("render stage spec has no render settings");
  const settings = {
    ...config.render, spillDir: renderSpillDir(deps.dataDir), ...(config.profile ? { profile: config.profile.type } : {}),
    ...(deps.qaTiming ? { timing: deps.qaTiming } : {}), ...(steps ? { steps } : {}),
    ...(input.artifacts.plate ? { plate: readPlate(input.artifacts.plate, input.artifacts, deps.store) } : {}),
  };
  return runRenderStage({ ...input, store: deps.store }, settings, deps.renderEngine ?? defaultRenderEngine(), deps.qaEngine ?? chromiumQaEngine(deps.media), deps.now);
}

function runScriptBody(config: StageSpec["config"], input: ModelStageInput, deps: BodyDeps): Promise<StageOutcome> {
  const seams = { ...(deps.runnerFor ? { runnerFor: deps.runnerFor } : {}), ...(deps.evalChecks ? { l0Checks: deps.evalChecks } : {}), ...(deps.signal ? { signal: deps.signal } : {}) };
  if (!config.model) throw new Error("script stage spec has no model");
  return runScriptStage(input, { model: config.model, ...(config.profile ? { profile: config.profile.type } : {}), ...seams });
}

function runAuditionBody(config: StageSpec["config"], input: ModelStageInput, deps: BodyDeps): Promise<StageOutcome> {
  if (!config.profile || !config.structures || !config.model || !config.judge) throw new Error("audition stage spec has no profile, structure registry, model or judge");
  const seams = { ...(deps.runnerFor ? { runnerFor: deps.runnerFor } : {}), ...(deps.harnessFor ? { harnessFor: deps.harnessFor } : {}), ...(deps.signal ? { signal: deps.signal } : {}) };
  return runAuditionStage(input, { profile: config.profile, structures: config.structures, model: config.model, judge: config.judge }, seams);
}

function runTtsBody(config: StageSpec["config"], input: ModelStageInput, deps: BodyDeps): Promise<StageOutcome> {
  if (!config.voice || !config.rates) throw new Error("tts stage spec has no voice or band rates");
  const takesDir = path.join(deps.dataDir, "tts-takes");
  return runTtsStage({ ...input, store: deps.store }, { voice: config.voice, rates: config.rates }, { engine: deps.ttsEngine ?? kokoroEngine, takesDir });
}

function runSheetsBody(config: StageSpec["config"], input: ModelStageInput, deps: BodyDeps): Promise<StageOutcome> {
  if (!config.sheets) throw new Error("sheets stage spec has no sidecar settings");
  const { take, day, status, stem } = config.sheets;
  const settings = { status, stem, ...(take ? { take } : {}), ...(day ? { day } : {}), ...(config.profile ? { profile: config.profile.type } : {}), ...(config.video ? { video: config.video } : {}) };
  return runSheetsStage({ ...input, store: deps.store }, settings, deps.media ?? ffmpegMedia(), deps.ffmpeg);
}

function runQaBody(config: StageSpec["config"], input: ModelStageInput, deps: BodyDeps): Promise<StageOutcome> {
  if (!config.qa) throw new Error("qa stage spec has no gate profile");
  const settings = { ...config.qa, ...(config.profile ? { profile: config.profile.type } : {}), ...(deps.qaTiming ? { timing: deps.qaTiming } : {}) };
  return runQaStage({ ...input, store: deps.store }, settings, deps.qaEngine ?? chromiumQaEngine(deps.media));
}

export function stageRecord(stage: StageName, startedAt: Date, endedAt: Date, outcome: StageOutcome): StageRecord {
  return {
    stage,
    bridged: false,
    startedAt: startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
    wallMs: endedAt.getTime() - startedAt.getTime(),
    usage: outcome.usage ?? NO_USAGE,
    retries: outcome.retries ?? 0,
    outputs: outcome.outputs,
    checks: outcome.checks ?? [],
    notes: outcome.notes ?? [],
  };
}

/** The record of a stage that threw: its timing, and its spend when the body had spent before failing. */
export function failedRecord(stage: StageName, startedAt: Date, endedAt: Date, error: unknown): StageRecord {
  const spent = error instanceof StageFailure ? { usage: error.usage, retries: error.retries, checks: [...error.checks], outputs: error.outputs } : {};
  return stageRecord(stage, startedAt, endedAt, { outputs: {}, checks: [], ...spent, notes: [error instanceof Error ? error.message : String(error)] });
}

/** The route for every child's `body:<stage>` step. A failed body leaves its record in the child's `failed/<stage>.json`. */
export function bodyRoute(deps: BodyDeps): StepRoute {
  const now = deps.now ?? (() => new Date());
  return codeRecordRoute(BODY_STEP, async (raw: StageSpec, step) => {
    const spec = StageSpecSchema.parse(raw);
    const startedAt = now();
    const input: ModelStageInput = { artifacts: spec.inputs, store: deps.store, from: { runId: step.runId, stage: spec.stage }, remainingUsd: spec.remainingUsd };
    try {
      const outcome = await runBody(spec, input, deps);
      const record = stageRecord(spec.stage, startedAt, now(), outcome);
      return { result: record, ...(record.usage.calls > 0 ? { usage: stepUsage(record.usage) } : {}) };
    } catch (error) {
      writeJson(runPaths(deps.dataDir, step.runId).failed(spec.stage), failedRecord(spec.stage, startedAt, now(), error));
      throw error;
    }
  });
}

const ChecksInputSchema = z.object({ spec: StageSpecSchema, body: StageRecordSchema });

/**
 * The route for every child's `checks:<stage>` step: it adds the stage's checks to the body's record. Any failed
 * gate, the body's or its own, fails the stage and leaves the record, verdicts included, in `failed/<stage>.json`.
 */
export function checksRoute(deps: Pick<BodyDeps, "dataDir" | "store" | "evalChecks" | "now"> & { judge?: CheckJudge }): StepRoute {
  const now = deps.now ?? (() => new Date());
  return codeRecordRoute(CHECKS_STEP, async (raw: z.input<typeof ChecksInputSchema>, step) => {
    const { spec, body } = ChecksInputSchema.parse(raw);
    const input = { artifacts: { ...spec.inputs, ...body.outputs }, store: deps.store, l0Checks: deps.evalChecks ?? L0_CHECKS };
    const run = runStageChecks(spec.stage, input);
    // A stage that already failed a gate is done; the model-backed checks would spend on a script nobody keeps.
    const judged = await runJudgedChecks(spec.stage, input, failedGates([...body.checks, ...run.checks]).length === 0 ? deps.judge : undefined);
    const endedAt = now();
    const record: StageRecord = {
      ...body, endedAt: endedAt.toISOString(), wallMs: endedAt.getTime() - Date.parse(body.startedAt), usage: addUsage(body.usage, judged.usage),
      checks: [...body.checks, ...run.checks, ...judged.checks], notes: [...body.notes, ...run.notes, ...judged.notes],
    };
    const red = failedGates(record.checks);
    if (red.length === 0) return { result: record, ...(judged.usage.calls > 0 ? { usage: stepUsage(judged.usage) } : {}) };
    const message = `${spec.stage}: gate ${red.map((check) => `${check.name} failed (${check.detail ?? "no detail"})`).join("; ")}`;
    writeJson(runPaths(deps.dataDir, step.runId).failed(spec.stage), { ...record, notes: [...record.notes, message] });
    throw new Error(message);
  });
}

/** The step ids an `explainer.<stage>` child dispatches; the host asserts each has a route. */
export const childStepIds = (stage: CachedStage): string[] => [`${BODY_STEP}:${stage}`, `${CHECKS_STEP}:${stage}`, ...(stage === "resolve" ? LAYER_STEP_IDS : [])];

/** Every route a child stage run dispatches to: its body, its checks, and resolve's custom-layer builds. */
export function childRoutes(deps: BodyDeps & { judge?: CheckJudge; worker?: BeatWorker; repairer?: LayerRepairer; textCheck?: LayerTextCheck }): StepRoute[] {
  return [bodyRoute(deps), checksRoute(deps), ...layerRoutes(deps)];
}
