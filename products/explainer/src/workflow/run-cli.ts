import { readFileSync } from "node:fs";
import path from "node:path";
import { appDirs, consoleInboxDir } from "@titan-design/app-paths";
import { Command, CommanderError, InvalidArgumentError, Option } from "commander";
import { JudgeConfigSchema } from "../eval-harness.js";
import { plateFromFlags, type PlateFlags } from "../render/plate-option.js";
import { MAX_REWRITE_ROUNDS } from "../rewrite-plan.js";
import { DEFAULT_BUDGET_USD, DEFAULT_SCRIPT_MODEL, resumeVideo, runVideo, writeReport, type RunHost, type RunOutcome } from "./host.js";
import { REFLECTION_MODES, type ReflectionConfig, type ReflectionMode } from "../reflection-export.js";
import { STAGES, type StageName } from "./records.js";
import { compareReports, renderCompare } from "./report.js";
import { failureLines } from "./run-failure.js";
import { foldVideoReport } from "./video-report.js";
import { CLI_FACT_ADAPTERS, gatherFacts, gatherRequest, type GatherDeps, type GatherFlags, type GatherRequest } from "./run-gather.js";

const EXIT = { OK: 0, FAILED: 1, USAGE: 2 } as const;

interface RunFlags extends PlateFlags {
  dataDir?: string;
  spine?: string;
  facts?: string;
  from: StageName;
  to: StageName;
  base?: string;
  pin: Record<string, string>;
  variant: Partial<Record<StageName, string>>;
  sample: Partial<Record<StageName, number>>;
  video?: string;
  budgetUsd: number;
  scriptModel: string;
  judge?: string;
  rounds: number;
  factsFrom?: GatherFlags["factsFrom"];
  type?: string;
  day?: string;
  repo: string[];
  transcripts: string[];
  initiative: string;
  article?: string;
  claims?: string;
  label?: string;
  lanes?: string;
  decisions?: string;
  dryRun?: boolean;
  profile?: string;
  theater?: string;
  reflection: ReflectionMode;
  asker: string;
  retroDir?: string;
  listenerQuestions?: boolean;
  listenerThreshold?: number;
  edit?: string;
}

/** Everything but the data dir is injectable, so the CLI runs on fakes in a test. */
export interface RunCliDeps {
  host?: Omit<RunHost, "dataDir">;
  gather?: GatherDeps;
  out?: (text: string) => void;
  err?: (text: string) => void;
  /** Sees the outcome of a `run` that reached its stages, so a wrapping command can read the run id, status and spend. */
  onOutcome?: (outcome: RunOutcome) => void;
}

type Io = Required<Pick<RunCliDeps, "out" | "err">>;

/** `name=value`, collected into a map; `check` validates the pair. */
export function pairs<V>(flag: string, check: (name: string, value: string) => V) {
  return (text: string, acc: Record<string, V> = {}): Record<string, V> => {
    const at = text.indexOf("=");
    if (at <= 0 || at === text.length - 1) throw new InvalidArgumentError(`${flag} takes name=value, got "${text}"`);
    return { ...acc, [text.slice(0, at)]: check(text.slice(0, at), text.slice(at + 1)) };
  };
}

const SHA = /^[0-9a-f]{64}$/;
export const shaPair = (flag: string) => pairs(flag, (_name, value) => {
  if (!SHA.test(value)) throw new InvalidArgumentError(`${flag} needs a full sha256, got "${value}"`);
  return value;
});
const stageName = (flag: string, name: string): StageName => {
  const stage = STAGES.find((s) => s === name);
  if (!stage) throw new InvalidArgumentError(`${flag} names no stage "${name}"; stages: ${STAGES.join(", ")}`);
  return stage;
};

export function sampleIndex(text: string): number {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 0) throw new InvalidArgumentError(`a sample index is an integer from 0, got "${text}"`);
  return value;
}

/** A sample count for `--samples`; a measure past 20 samples per case is a typo, not a plan. */
export function sampleCount(text: string): number {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1 || value > 20) throw new InvalidArgumentError(`--samples must be an integer from 1 to 20, got "${text}"`);
  return value;
}

/** A unit slip (`--budget-usd 2000`) would otherwise lift the backstop the cap exists to be. */
export function budget(text: string): number {
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0 || value > 500) throw new InvalidArgumentError(`--budget-usd must be a number above 0 and at most 500, got "${text}"`);
  return value;
}

export function rounds(text: string): number {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1 || value > MAX_REWRITE_ROUNDS) throw new InvalidArgumentError(`--rounds must be an integer from 1 to ${MAX_REWRITE_ROUNDS}, got "${text}"`);
  return value;
}

export const dataDirOption = () => new Option("--data-dir <dir>", "run state, artifacts, run reports and the bridge host file bridge.json (default: the per-user data dir)");
/** A bridge a profile names is the host's, so it is read from the per-user data dir whatever `--data-dir` says. */
export const hostFor = (flags: { dataDir?: string }, deps: RunCliDeps): RunHost =>
  ({ bridgeHome: appDirs("explainer").data, ...deps.host, dataDir: flags.dataDir ?? appDirs("explainer").data });

function summary(result: RunOutcome, io: Io, deps: RunCliDeps): number {
  deps.onOutcome?.(result);
  const t = result.report.totals;
  io.out(`run ${result.runId}: ${result.status}; $${t.usd.toFixed(4)} over ${t.calls} model calls; ${(result.report.runWallMs / 1000).toFixed(1)} s\n`);
  io.out(`report: ${result.reportPath}\n`);
  if (result.error) io.err(`${result.error}\n`);
  if (result.status !== "completed") for (const line of failureLines(result.report)) io.err(`${line}\n`);
  if (result.status !== "completed") io.err(`continue with: explainer run resume ${result.runId}\n`);
  return result.status === "completed" ? EXIT.OK : EXIT.FAILED;
}

const collect = (value: string, acc: string[] = []): string[] => [...acc, value];

const utcDate = (at: Date): string => at.toISOString().slice(0, 10);

/** `yesterday` resolves at parse time, so an unattended timer just after midnight UTC gathers the day that has closed. */
function isDay(text: string): string {
  if (text === "yesterday") return utcDate(new Date(Date.now() - 86_400_000));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new InvalidArgumentError(`--day takes YYYY-MM-DD or yesterday, got "${text}"`);
  return text;
}

interface RunInputs {
  facts?: string;
  gather?: GatherRequest;
}

/**
 * With `--facts-from`, a run from `gather` hands the request to its gather stage; any other start gathers first, and
 * the facts pack it writes is the one the run starts from. The gather's notes go to stderr.
 */
async function inputsFor(flags: RunFlags, deps: RunCliDeps, io: Io): Promise<RunInputs> {
  if (!flags.factsFrom) return flags.facts ? { facts: flags.facts } : {};
  const lanes = flags.lanes ?? deps.gather?.lanesFile;
  const { dataDir } = hostFor(flags, deps);
  const request = gatherRequest({ ...flags, factsFrom: flags.factsFrom, ...(lanes ? { lanes } : {}) }, dataDir);
  if (request.adapter === "gatherDaily" && request.day === utcDate(new Date())) io.err(`note: ${request.day} is the current UTC day; its window is not closed, so the gather reads a partial day\n`);
  if (flags.from === "gather") return { gather: request };
  const gathered = await gatherFacts(request, dataDir, deps.gather);
  io.out(`gathered ${gathered.items} facts for ${gathered.type} ${request.day}: ${gathered.facts}${gathered.record ? ` (record ${gathered.record})` : ""}\n`);
  for (const note of gathered.notes) io.err(`note: ${note}\n`);
  return { facts: gathered.facts };
}

function addGatherOptions(command: Command): Command {
  return command
    .addOption(new Option("--facts-from <adapter>", "gather the facts pack with the type's facts adapter instead of --facts; as the gather stage with --from gather").choices(CLI_FACT_ADAPTERS).conflicts("facts"))
    .option("--type <type>", "the video type whose profile lists the --facts-from adapter (daily-overview for gatherDaily, paper-summary for gatherArticle)")
    .option("--day <date>", "the UTC day gatherDaily covers, and the day a gather directory is named for, YYYY-MM-DD or yesterday (default: today)", isDay)
    .option("--repo <owner/name>", "a repo whose PRs gatherDaily reads (repeatable; default: the repos in <data dir>/daily/sources.yaml)", collect, [])
    .option("--transcripts <dir>", "a Claude Code transcript root for gatherDaily (repeatable; default: every local profile)", collect, [])
    .option("--initiative <slug>", "the active-work initiative gatherDaily snapshots, read-only", "titan-platform")
    .option("--lanes <file>", "the lanes rule file gatherDaily places merged PRs with (default: daily/lanes.yaml under the data dir, else the doctrine default)")
    .option("--decisions <file>", "the owner's decisions log; gatherDaily turns its entries stamped inside the day into decision facts (default: the decisions path in <data dir>/daily/sources.yaml)")
    .option("--article <path>", "the article or paper as markdown, for gatherArticle")
    .option("--claims <path>", "a JSON array of proposed claims, each with its verbatim quote, for gatherArticle")
    .option("--label <text>", "the source chip's label for gatherArticle (default: the article's file name)")
    .option("--dry-run", "gather and print the plan, then stop before any stage runs");
}

async function runAction(flags: RunFlags, deps: RunCliDeps, io: Io): Promise<number> {
  const { facts, gather } = await inputsFor(flags, deps, io);
  if (flags.dryRun) {
    io.out(`dry run: would run ${flags.from} to ${flags.to}${facts ? ` with facts ${facts}` : ""}${gather ? ` gathering with ${gather.adapter}` : ""}\n`);
    return EXIT.OK;
  }
  const judge = flags.judge ? JudgeConfigSchema.parse(JSON.parse(readFileSync(flags.judge, "utf8"))) : undefined;
  const plate = plateFromFlags(flags);
  const result = await runVideo({
    ...(flags.spine ? { spine: flags.spine } : {}), ...(facts ? { facts } : {}), ...(flags.base ? { base: flags.base } : {}),
    ...(flags.video ? { video: flags.video } : {}), pins: flags.pin, variants: flags.variant, samples: flags.sample,
    from: flags.from, to: flags.to, budgetUsd: flags.budgetUsd, scriptModel: flags.scriptModel, ...(judge ? { judge } : {}), rounds: flags.rounds,
    ...(flags.profile ? { profile: flags.profile } : {}), ...(gather ? { gather } : {}), ...(flags.theater ? { theater: path.resolve(flags.theater) } : {}),
    ...(flags.edit ? { edit: flags.edit } : {}), ...(plate ? { plate } : {}),
  }, withListener({ ...hostFor(flags, deps), ...(deps.gather ? { gather: deps.gather } : {}), reflection: deps.host?.reflection ?? reflectionFor(flags) }, flags));
  return summary(result, io, deps);
}

function reflectionFor(flags: RunFlags): ReflectionConfig {
  return { mode: flags.reflection, asker: flags.asker, spoolDir: consoleInboxDir({ env: process.env }), ...(flags.retroDir ? { retroDir: path.resolve(flags.retroDir) } : {}) };
}

function threshold(text: string): number {
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) throw new InvalidArgumentError(`--listener-threshold must be a number of questions a sentence, 0 or more, got "${text}"`);
  return value;
}

function withListener(host: RunHost, flags: RunFlags): RunHost {
  if (!flags.listenerQuestions && flags.listenerThreshold === undefined) return host;
  return { ...host, listener: flags.listenerThreshold === undefined ? {} : { threshold: flags.listenerThreshold } };
}

function runCommand(deps: RunCliDeps, io: Io, onResult: (code: number) => void): Command {
  return addGatherOptions(new Command("run"))
    .description("Make one explainer video end to end on the workflow runtime, then write run-report.md (see also `run report --help`, `run resume --help`)")
    .addOption(dataDirOption())
    .option("--spine <file>", "story spine markdown; required from script unless --base supplies it")
    .option("--facts <file>", "facts pack, markdown or JSON lines; required from audition or script unless --base supplies it")
    .option("--profile <type>", "the video type whose profile the audition reads, and whose named bridge renders; required from audition")
    .option("--theater <dir>", "the folder export links the video into, in place of the bridge's theater.dir")
    .option("--plate <video>", "a background plate under the whole render; a run with a base keeps the base run's plate unless given one")
    .option("--plate-beats <map.json>", "a JSON map of beat id to plate video, paths relative to the map; other beats sit on black")
    .addOption(new Option("--reflection <mode>", "where the script's reflection chapter lands after export: one owner-queue deposit a day, a dated retro file, or nowhere").choices(REFLECTION_MODES).default("off"))
    .option("--asker <seat>", "the seat running the pipeline, the asker of the reflection deposit", "explainer")
    .option("--retro-dir <dir>", "where --reflection retro-file writes <day>-daily.md")
    .addOption(new Option("--from <stage>", "first stage to run; earlier stages reuse the base run's outputs").choices(STAGES).default("script"))
    .addOption(new Option("--to <stage>", "last stage to run; a run that stops before export never reaches the theater").choices(STAGES).default("export"))
    .option("--base <runId>", "the run whose outputs stand in for the stages before --from (default: the latest run, unless --pin is given)")
    .option("--pin <name=sha>", "an artifact from the store, laid over the base run's (repeatable); seed-draft=<sha> with --from script repairs that stored draft instead of drafting", shaPair("--pin"), {})
    .option("--variant <stage=file>", "a stage variant file, explainer.variant/v1 (repeatable)", pairs("--variant", (name, file) => (stageName("--variant", name), file)), {})
    .option("--sample <stage=k>", "the sample index for a stage, part of its cache key (repeatable)", pairs("--sample", (name, k) => (stageName("--sample", name), sampleIndex(k))), {})
    .option("--video <id>", "the video this run belongs to (default: the base run's, or a new video)")
    .option("--budget-usd <usd>", "spend cap: a hard stop before the next stage once model spend reaches it", budget, DEFAULT_BUDGET_USD)
    .option("--script-model <model>", "model for the script stage", DEFAULT_SCRIPT_MODEL)
    .option("--judge <file>", "model config JSON for the rewrite stage, as for `explainer rewrite` (default: claude-print sonnet)")
    .option("--rounds <n>", `rewrite rounds, 1 to ${MAX_REWRITE_ROUNDS}`, rounds, MAX_REWRITE_ROUNDS)
    .option("--listener-questions", "also run the reported listener-questions check on the script stage, on the --judge model (it spends)")
    .option("--listener-threshold <q>", "questions a sentence above which listener-questions reports red (implies --listener-questions; default: none)", threshold)
    .option("--edit <editId>", "the owner edit this run carries (`explainer edit apply --start` passes it); needs the edit's --base")
    .exitOverride()
    .action(async (flags: RunFlags) => onResult(await runAction(flags, deps, io)));
}

function reportCommand(deps: RunCliDeps, io: Io, onResult: (code: number) => void): Command {
  return new Command("report")
    .description("Fold a run's stage records into run-report.md and run-report.json in its run directory, or with --video every run of a video into one cost report")
    .argument("[runId]")
    .addOption(dataDirOption())
    .option("--json", "print the report JSON instead of the markdown")
    .option("--compare <runId>", "also print each stage's spend and wall time delta, cache hits and changed output shas against this run")
    .option("--video <videoId>", "fold every run of this video into one cost report by run, stage and step, printed as JSON; writes no file")
    .exitOverride()
    .action((runId: string | undefined, flags: { dataDir?: string; json?: boolean; compare?: string; video?: string }) => {
      const host = hostFor(flags, deps);
      if (flags.video !== undefined) {
        if (runId !== undefined || flags.compare !== undefined) throw new InvalidArgumentError("--video takes no <runId> and no --compare");
        io.out(`${JSON.stringify(foldVideoReport(flags.video, host), null, 2)}\n`);
        return onResult(EXIT.OK);
      }
      if (runId === undefined) throw new InvalidArgumentError("report needs a <runId> or --video <videoId>");
      const { report, reportPath } = writeReport(runId, host);
      const other = flags.compare ? writeReport(flags.compare, host).report : undefined;
      if (flags.json) io.out(`${JSON.stringify(other ? { ...report, compare: compareReports(other, report) } : report, null, 2)}\n`);
      else io.out(`${readFileSync(reportPath, "utf8")}${other ? `\n${renderCompare(other, report)}` : ""}`);
      onResult(EXIT.OK);
    });
}

function resumeCommand(deps: RunCliDeps, io: Io, onResult: (code: number) => void): Command {
  return new Command("resume")
    .description("Pick a run up: drive a crashed run on, or start a linked run from the stage a stopped or failed run did not finish")
    .argument("<runId>")
    .addOption(dataDirOption())
    .option("--budget-usd <usd>", "a new spend cap for the resumed run", budget)
    .exitOverride()
    .action(async (runId: string, flags: { dataDir?: string; budgetUsd?: number }) => {
      onResult(summary(await resumeVideo(runId, hostFor(flags, deps), flags.budgetUsd === undefined ? {} : { budgetUsd: flags.budgetUsd }), io, deps));
    });
}

/** `explainer run [...]`, `explainer run report <runId>`, `explainer run resume <runId>`: exit 0 on a completed run, 1 on a stopped or failed one, 2 on usage. */
export async function runRunCli(argv: readonly string[], deps: RunCliDeps = {}): Promise<number> {
  const io: Io = { out: deps.out ?? ((text) => process.stdout.write(text)), err: deps.err ?? ((text) => process.stderr.write(text)) };
  let code: number = EXIT.OK;
  const onResult = (next: number): void => {
    code = next;
  };
  const program = new Command("explainer").exitOverride().configureOutput({ writeOut: io.out, writeErr: io.err });
  // `run` takes options of its own, so report and resume each get their own `run` node, as `rewrite measure` does.
  const sub = argv[1] === "report" ? reportCommand : argv[1] === "resume" ? resumeCommand : undefined;
  program.addCommand(sub ? new Command("run").addCommand(sub(deps, io, onResult)) : runCommand(deps, io, onResult));
  try {
    await program.parseAsync([...argv], { from: "user" });
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode === 0 ? EXIT.OK : EXIT.USAGE;
    io.err(`run: ${error instanceof Error ? error.message : String(error)}\n`);
    return EXIT.USAGE;
  }
  return code;
}
