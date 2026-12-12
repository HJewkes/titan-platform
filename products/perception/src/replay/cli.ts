import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { promisify } from "node:util";
import { appDirs } from "@titan-design/app-paths";
import { formatEventLog, readEventLog, sha256File, type Clip, type Clock, type ReplayEvent, type Sleep } from "@titan-design/media-replay";
import type { Term } from "@titan-design/speech-stt";
import type { Command } from "commander";
import { attachToClips, loadNote, processProbe, resourceSampler, startSampling, type ResourceProbe } from "../bench/resources.js";
import { defaultBenchDir, hostRole, paramsRow, type ParamsRow } from "../bench/rules.js";
import { readManifest } from "../corpus/manifest.js";
import { loadSpec } from "../corpus/spec.js";
import { corpusRoot, defaultManifestPath, defaultSpecDir, PACKAGE_DIR } from "../paths.js";
import { storeLoader, type LoadTracks } from "./load.js";
import { eventsByClip } from "./log.js";
import { loadPipeline, pipelineNames, turnRoles, type LoadedPipeline, type PipelineOptions } from "./pipelines/index.js";
import { keywordPhrases } from "./pipelines/kws.js";
import { segmenterOptions } from "./pipelines/stt-common.js";
import { buildReport, machineClass, reportMarkdown, type RunMeta, type RunReport } from "./report.js";
import { replayClips } from "./run.js";
import { scoreSets } from "./score.js";
import { selectClips } from "./select.js";
import { streamClip } from "./stream.js";

export interface ReplayCliDeps {
  write: (line: string) => void;
  env: Readonly<Record<string, string | undefined>>;
  /** Where `replay stream` writes PCM. */
  stdout: Writable;
  gitSha: () => Promise<string>;
  loader: (root: string) => LoadTracks;
  pipeline: (name: string, options: PipelineOptions) => LoadedPipeline;
  clock?: Clock;
  sleep?: Sleep;
  /** What `--sample-resources` reads; this process when unset. */
  probe?: (childPids?: () => readonly number[]) => ResourceProbe;
}

const execFileAsync = promisify(execFile);

async function packageGitSha(): Promise<string> {
  try {
    return (await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: PACKAGE_DIR })).stdout.trim();
  } catch {
    return "unknown";
  }
}

export const realReplayDeps = (write: ReplayCliDeps["write"], env: ReplayCliDeps["env"]): ReplayCliDeps => ({
  write,
  env,
  stdout: process.stdout,
  gitSha: packageGitSha,
  loader: (root) => storeLoader(root),
  pipeline: loadPipeline,
});

interface CorpusOptions {
  manifest?: string;
  root?: string;
  spec?: string;
}

const withCorpusOptions = (command: Command): Command =>
  command
    .option("--manifest <file>", "manifest (default: the product's corpus/manifest.json)")
    .option("--root <dir>", "corpus root (default: $PERCEPTION_CORPUS_DIR, else the per-user cache)")
    .option("--spec <dir>", "rule files, for term aliases (default: the product's corpus/spec)");

function scoringTerms(opts: CorpusOptions): Term[] {
  return loadSpec(opts.spec ?? defaultSpecDir()).terms.terms.map(({ term, aliases }) => ({ term, aliases }));
}

interface RunIdentity extends Pick<RunMeta, "pipeline" | "mode"> {
  row?: ParamsRow;
}

/**
 * The row's scoring settings and, for a keywords row, its own phrases, so per-phrase recall lists only those.
 * Its segmenter settings sit at the top of a silero row and under `segmenter` in every other.
 */
function scoreOptions(row: ParamsRow | undefined) {
  const keywords = row?.params.keywords;
  const segmenter = segmenterOptions(row?.params.segmenter ?? row?.params);
  return { ...row?.score, segmenter, ...(typeof keywords === "string" ? { phrases: keywordPhrases(keywords) } : {}) };
}

async function finishReport(identity: RunIdentity, clips: readonly Clip[], events: readonly ReplayEvent[], ctx: { opts: CorpusOptions; deps: ReplayCliDeps }): Promise<RunReport> {
  const manifestPath = ctx.opts.manifest ?? defaultManifestPath();
  const roles = turnRoles(identity.pipeline, identity.row?.params);
  const rows = scoreSets(clips, eventsByClip(events), scoringTerms(ctx.opts), { ...scoreOptions(identity.row), ...roles });
  const role = hostRole(ctx.deps.env);
  const full: RunMeta = {
    pipeline: identity.pipeline,
    mode: identity.mode,
    machine: machineClass(),
    gitSha: await ctx.deps.gitSha(),
    manifestSha256: await sha256File(manifestPath),
    ...(identity.row ? { params: { id: identity.row.id, label: identity.row.label } } : {}),
    ...(role ? { hostRole: role } : {}),
  };
  return buildReport(full, rows, events);
}

async function writeOutputs(out: string, report: RunReport, events: readonly ReplayEvent[], keepLog = true): Promise<void> {
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "clips.txt"), [...eventsByClip(events).keys()].map((id) => `${id}\n`).join(""));
  if (keepLog) await writeFile(join(out, "events.jsonl"), formatEventLog(events));
  await writeFile(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(join(out, "report.md"), reportMarkdown(report));
}

interface RunOptions extends CorpusOptions {
  set: string[];
  pipeline: string;
  realtime?: boolean;
  out?: string;
  limit?: string;
  modelCache?: string;
  params?: string;
  tailMs?: string;
  sampleResources?: boolean;
}

function parseLimit(limit: string | undefined): number | undefined {
  if (limit === undefined) return undefined;
  const n = Number(limit);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--limit takes a positive whole number, not ${limit}`);
  return n;
}

/** `--tail-ms` wins over the params row's `run.tailSilenceUs`; neither leaves media-replay's default. */
function tailSilenceUs(tailMs: string | undefined, row: ParamsRow | undefined): number | undefined {
  if (tailMs === undefined) return row?.run.tailSilenceUs;
  const ms = Number(tailMs);
  if (!Number.isInteger(ms) || ms < 0) throw new Error(`--tail-ms takes a whole number of milliseconds, not ${tailMs}`);
  return ms * 1000;
}

const defaultOut = (env: ReplayCliDeps["env"], name: string): string =>
  join(appDirs("perception", { env }).cache, "runs", `${new Date().toISOString().replace(/[:.]/g, "-")}-${name}`);

interface Replayed {
  events: ReplayEvent[];
  row?: ParamsRow;
}

const loadParams = (opts: RunOptions): ParamsRow | undefined =>
  opts.params === undefined ? undefined : paramsRow(join(defaultBenchDir(), "pipelines.json"), opts.params, opts.pipeline);

async function replayAll(opts: RunOptions, clips: readonly Clip[], pipeline: LoadedPipeline, ctx: { row: ParamsRow | undefined; deps: ReplayCliDeps }): Promise<ReplayEvent[]> {
  const { deps } = ctx;
  try {
    const load = deps.loader(opts.root ?? corpusRoot({ env: deps.env }));
    const tail = tailSilenceUs(opts.tailMs, ctx.row);
    const paced = { realtime: opts.realtime ?? false, ...(tail === undefined ? {} : { tailSilenceUs: tail }), ...pacing(deps) };
    return await replayClips({ clips, load, pipeline, ...paced, onClip: (clip) => deps.write(`replayed ${clip.id}`) });
  } finally {
    await pipeline.dispose();
  }
}

/** Stops the sampler however the replay ends, so a failed run leaves no timer holding the process open. */
async function sampledReplay(replay: () => Promise<ReplayEvent[]>, stop: (() => Promise<readonly ReplayEvent[]>) | undefined): Promise<{ log: ReplayEvent[]; notes: readonly ReplayEvent[] }> {
  let log: ReplayEvent[];
  try {
    log = await replay();
  } catch (error) {
    await stop?.().catch(() => undefined);
    throw error;
  }
  return { log, notes: stop ? await stop() : [] };
}

/** Leaves out the clips the pipeline learns from, so a calibrated row is never scored on its own calibration. */
function unreserved(clips: readonly Clip[], pipeline: LoadedPipeline, deps: ReplayCliDeps): readonly Clip[] {
  const { reserves } = pipeline;
  if (!reserves) return clips;
  const kept = clips.filter((clip) => !reserves(clip));
  if (kept.length < clips.length) deps.write(`left out ${clips.length - kept.length} clips the pipeline enrols or calibrates on`);
  return kept;
}

/** A pipeline whose model never became ready is torn down before the error goes up, so no sidecar outlives the run. */
async function readyOrDisposed(pipeline: LoadedPipeline): Promise<void> {
  try {
    await pipeline.ready;
  } catch (error) {
    await pipeline.dispose();
    throw error;
  }
}

/** With `--sample-resources`, the cold load and a CPU and RSS reading every 500 ms go into the log as notes. */
async function replayWith(opts: RunOptions, clips: readonly Clip[], deps: ReplayCliDeps): Promise<Replayed> {
  const row = loadParams(opts);
  const options: PipelineOptions = { ...(opts.modelCache ? { modelCache: opts.modelCache } : {}), ...(row ? { params: row.params } : {}), realtime: opts.realtime ?? false };
  const loadStart = process.hrtime.bigint();
  const pipeline = deps.pipeline(opts.pipeline, options);
  await readyOrDisposed(pipeline);
  const loaded = loadNote(loadStart, process.hrtime.bigint());
  const scored = unreserved(clips, pipeline, deps);
  const stop = opts.sampleResources ? startSampling(resourceSampler((deps.probe ?? processProbe)(pipeline.childPids))) : undefined;
  const { log, notes } = await sampledReplay(() => replayAll(opts, scored, pipeline, { row, deps }), stop);
  const events = stop ? attachToClips(log, [loaded, ...notes]) : log;
  return { events, ...(row ? { row } : {}) };
}

async function runAction(opts: RunOptions, deps: ReplayCliDeps): Promise<void> {
  const manifest = readManifest(opts.manifest ?? defaultManifestPath());
  const clips = selectClips(manifest.clips, opts.set, parseLimit(opts.limit));
  const { events, row } = await replayWith(opts, clips, deps);
  const identity = { pipeline: opts.pipeline, mode: opts.realtime ? ("realtime" as const) : ("fast" as const), ...(row ? { row } : {}) };
  const report = await finishReport(identity, manifest.clips, events, { opts, deps });
  const out = opts.out ?? defaultOut(deps.env, `${opts.set.join("+")}-${opts.pipeline}${row ? `-${row.id}` : ""}`);
  await writeOutputs(out, report, events);
  deps.write(reportMarkdown(report));
  deps.write(`wrote ${out}`);
}

const pacing = (deps: ReplayCliDeps) => ({ ...(deps.clock ? { clock: deps.clock } : {}), ...(deps.sleep ? { sleep: deps.sleep } : {}) });

function addRun(replay: Command, deps: ReplayCliDeps): void {
  withCorpusOptions(replay.command("run"))
    .description("Replay every clip of the sets through a pipeline; write the event log and a report")
    .requiredOption("--set <name...>", "sets to replay: core, or a set name from the manifest")
    .requiredOption("--pipeline <name>", `pipeline under test: ${pipelineNames().join(", ")}`)
    .option("--realtime", "pace frames at real time (default: as fast as the pipeline takes them)")
    .option("--out <dir>", "where events.jsonl, clips.txt, report.json and report.md go (default: the per-user cache)")
    .option("--limit <n>", "replay only the first n clips")
    .option("--model-cache <dir>", "model weight cache for batch-whisper")
    .option("--params <row>", "a row id in the product's bench/pipelines.json, for the same pipeline")
    .option("--tail-ms <ms>", "silence appended after each clip (default: the params row's run.tailSilenceUs, else 1500)")
    .option("--sample-resources", "log cold load, CPU and RSS (and sidecars through ps) every 500 ms as note events")
    .action((opts: RunOptions) => runAction(opts, deps));
}

interface StreamOptions extends CorpusOptions {
  clip: string;
  log?: string;
  fast?: boolean;
}

async function streamAction(opts: StreamOptions, deps: ReplayCliDeps): Promise<void> {
  const clip = readManifest(opts.manifest ?? defaultManifestPath()).clips.find((c) => c.id === opts.clip);
  if (!clip) throw new Error(`no clip ${opts.clip} in the manifest`);
  const load = deps.loader(opts.root ?? corpusRoot({ env: deps.env }));
  const events = await streamClip({ clip, load, out: deps.stdout, realtime: !opts.fast, ...pacing(deps) });
  if (opts.log) await writeFile(opts.log, formatEventLog(events));
}

function addStream(replay: Command, deps: ReplayCliDeps): void {
  withCorpusOptions(replay.command("stream"))
    .description("Write one clip as paced int16 LE mono PCM to stdout, then its tail silence")
    .requiredOption("--clip <id>", "clip id from the manifest")
    .option("--log <file>", "also write each frame's hand-over time as a JSONL event log")
    .option("--fast", "do not pace; write as fast as stdout takes it")
    .action((opts: StreamOptions) => streamAction(opts, deps));
}

interface ScoreOptions extends CorpusOptions {
  log: string[];
  out?: string;
  pipeline?: string;
  params?: string;
  mode?: string;
}

/** A log this product's `replay run` wrote can be re-scored under its own pipeline, params row and mode. */
function scoredIdentity(opts: ScoreOptions): RunIdentity {
  const mode = opts.mode ?? "external";
  if (mode !== "fast" && mode !== "realtime" && mode !== "external") throw new Error(`--mode takes fast, realtime or external, not ${mode}`);
  if (opts.params !== undefined && opts.pipeline === undefined) throw new Error("--params needs --pipeline");
  const pipeline = opts.pipeline ?? "external";
  const row = opts.params === undefined ? undefined : paramsRow(join(defaultBenchDir(), "pipelines.json"), opts.params, pipeline);
  return { pipeline, mode, ...(row ? { row } : {}) };
}

async function scoreAction(opts: ScoreOptions, deps: ReplayCliDeps): Promise<void> {
  const identity = scoredIdentity(opts);
  const events = (await Promise.all(opts.log.map((path) => readEventLog(path)))).flat();
  const clips = readManifest(opts.manifest ?? defaultManifestPath()).clips;
  const report = await finishReport(identity, clips, events, { opts, deps });
  if (opts.out) await writeOutputs(opts.out, report, events, false);
  deps.write(reportMarkdown(report));
}

function addScore(replay: Command, deps: ReplayCliDeps): void {
  withCorpusOptions(replay.command("score"))
    .description("Score JSONL event logs written by any process against the manifest labels")
    .requiredOption("--log <file...>", "event logs; each clip's events follow a note event with attrs.clip")
    .option("--out <dir>", "also write clips.txt, report.json and report.md here")
    .option("--pipeline <name>", "the pipeline that wrote the log, so its turn roles and report name are its own")
    .option("--params <row>", "the bench/pipelines.json row the log was run with, for its scoring settings and phrases")
    .option("--mode <mode>", "how the log was run: fast, realtime or external (default)")
    .action((opts: ScoreOptions) => scoreAction(opts, deps));
}

/** The `replay` command group: run, stream, score. */
export function addReplayCommands(program: Command, deps: ReplayCliDeps): Command {
  const replay = program.command("replay").description("Replay corpus clips through a pipeline and score what it did");
  addRun(replay, deps);
  addStream(replay, deps);
  addScore(replay, deps);
  return replay;
}
