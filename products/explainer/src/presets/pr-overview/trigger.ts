import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { GhRun, PrRef } from "./pr-read.js";

/** Shepherd's hold class for a PR waiting on the owner's Gate 2 visual sign-off. */
export const VISUAL_GATE_CLASS = "visual-gate2";
export const DECISION_BRIEF_CUT = "decision-brief";

/** The fields of one `titan-factory shepherd waiting --json` gate the trigger reads; the rest pass through unread. */
const WaitingGateSchema = z.looseObject({
  gateId: z.string(),
  repo: z.string(),
  pr: z.number().int().nullable(),
  head: z.string().nullable(),
  headIsCurrent: z.boolean().nullable(),
  held: z.string().nullable(),
});
export const WaitingSchema = z.looseObject({ owner: z.array(WaitingGateSchema), seat: z.array(WaitingGateSchema) });
export type Waiting = z.infer<typeof WaitingSchema>;

export interface BriefTarget extends PrRef {
  head: string;
  gateId: string;
}

/** Read the way Shepherd's own `holdClassOf` reads a hold reason: the text before the first ":". */
const holdClass = (reason: string | null): string | undefined => (reason?.includes(":") ? reason.slice(0, reason.indexOf(":")) : undefined);

/**
 * The PRs that get a decision brief without being asked (owner answer Q6): owner gates held at the visual gate,
 * on a head the gate still names. Seat gates and every other owner gate are on request only.
 */
export function autoBriefTargets(waiting: Waiting): BriefTarget[] {
  const targets = new Map<string, BriefTarget>();
  for (const gate of waiting.owner) {
    if (gate.pr === null || gate.head === null || gate.headIsCurrent === false || holdClass(gate.held) !== VISUAL_GATE_CLASS) continue;
    targets.set(`${gate.repo}#${gate.pr}`, { repo: gate.repo, number: gate.pr, head: gate.head, gateId: gate.gateId });
  }
  return [...targets.values()];
}

/** One brief directory per PR head, so a new head gets a new brief and a re-run sweep starts nothing twice. */
export const briefDir = (dataDir: string, target: Pick<BriefTarget, "repo" | "number" | "head">): string =>
  join(dataDir, "pr-briefs", `${target.repo.replace("/", "--")}--${target.number}--${target.head.slice(0, 12)}`);

const execFileAsync = promisify(execFile);
const OverdueExit = z.looseObject({ code: z.literal(1), stdout: z.string().trim().min(1) });

/** Runs `titan-factory` with its args; rejects, as `execFile` does, with `code` and `stdout` on a non-zero exit. */
export type FactoryExec = (args: string[]) => Promise<{ stdout: string }>;
const execFactory: FactoryExec = (args) => execFileAsync("titan-factory", args);

/** `shepherd waiting` exits 1 when an owner gate is overdue and still prints the list, so stdout is read either way. */
export async function shepherdWaiting(port?: number, exec: FactoryExec = execFactory): Promise<unknown> {
  const args = ["shepherd", "waiting", "--json", ...(port === undefined ? [] : ["--port", String(port)])];
  try {
    return JSON.parse((await exec(args)).stdout);
  } catch (error) {
    const overdue = OverdueExit.safeParse(error);
    if (overdue.success) return JSON.parse(overdue.data.stdout);
    throw error;
  }
}

/** `shepherd prs --json`: the open PRs of each seat repo from Shepherd's snapshot. */
export async function shepherdPrs(port?: number, exec: FactoryExec = execFactory): Promise<unknown> {
  return JSON.parse((await exec(["shepherd", "prs", "--json", ...(port === undefined ? [] : ["--port", String(port)])])).stdout);
}

/** Starts a decision-brief run for one PR, keeping its brief, gather and run record in `dir`. */
export type StartBrief = (target: BriefTarget, dir: string) => Promise<"started" | "refused">;

/** Marks a target found by changed-file path rather than by an owner gate. */
export const VISUAL_PATH_TRIGGER = "visual-path";

/** The fields of one `titan-factory shepherd prs --json` row the trigger reads; the rest pass through unread. */
const PrRowSchema = z.looseObject({
  repo: z.string(),
  number: z.number().int(),
  headSha: z.string().nullable(),
  state: z.string(),
  draft: z.boolean(),
});
const PrRowsSchema = z.array(PrRowSchema);

/** `**` crosses directories, `*` and `?` stay inside one path segment; every other character is literal. */
function globToRegExp(glob: string): RegExp {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]!;
    if (glob.startsWith("**/", i)) {
      source += "(?:.*/)?";
      i += 2;
    } else if (glob.startsWith("**", i)) {
      source += ".*";
      i += 1;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

const matchesAny = (patterns: RegExp[], file: string): boolean => patterns.some((pattern) => pattern.test(file));

/** The PR's changed file names through `gh pr diff --name-only`. */
export async function prChangedFiles(ref: PrRef, gh: GhRun): Promise<string[]> {
  const out = await gh(["pr", "diff", String(ref.number), "--repo", ref.repo, "--name-only"]);
  return out.split("\n").filter((line) => line.length > 0);
}

type OpenPr = PrRef & { head: string };

type Warn = (message: string) => void;

/** A zod or `JSON.parse` message can span lines; a warning is one. */
const causeLine = (error: unknown): string => (error instanceof Error ? error.message : String(error)).replace(/\s*\n\s*/g, " ");

/** Non-draft open PRs with a head, from Shepherd's snapshot alone. A list that cannot be read or parsed warns and is empty, so owner-gate starts still run. */
async function openPrs(readPrs: () => Promise<unknown>, warn?: Warn): Promise<OpenPr[]> {
  try {
    const rows = PrRowsSchema.parse(await readPrs()).filter((row) => row.state === "open" && !row.draft && row.headSha !== null);
    return rows.map((row) => ({ repo: row.repo, number: row.number, head: row.headSha! }));
  } catch (error) {
    warn?.(`cannot read the Shepherd PR list, so no --visual-path PR is found: ${causeLine(error)}`);
    return [];
  }
}

/** A PR whose files cannot be read is skipped, so one failing `gh` call does not end the sweep. */
async function touchesVisualPath(readFiles: (ref: PrRef) => Promise<string[]>, patterns: RegExp[], pr: OpenPr): Promise<boolean> {
  try {
    return (await readFiles(pr)).some((file) => matchesAny(patterns, file));
  } catch {
    return false;
  }
}

/** Every non-draft open PR at its current head with a changed file under a visual glob; each PR's files are read once. */
async function visualPathTargets(options: TriggerOptions): Promise<BriefTarget[]> {
  const { visualPaths, readPrs, readFiles } = options;
  if (!visualPaths?.length || !readPrs || !readFiles) return [];
  const patterns = visualPaths.map(globToRegExp);
  const targets: BriefTarget[] = [];
  for (const pr of await openPrs(readPrs, options.warn)) {
    if (await touchesVisualPath(readFiles, patterns, pr)) targets.push({ repo: pr.repo, number: pr.number, head: pr.head, gateId: VISUAL_PATH_TRIGGER });
  }
  return targets;
}

/** A PR found by both routes keeps its owner gate and is started once. */
async function sweepTargets(options: TriggerOptions): Promise<BriefTarget[]> {
  const targets = new Map<string, BriefTarget>();
  const all = [...autoBriefTargets(WaitingSchema.parse(await options.readWaiting())), ...(await visualPathTargets(options))];
  for (const target of all) if (!targets.has(`${target.repo}#${target.number}`)) targets.set(`${target.repo}#${target.number}`, target);
  return [...targets.values()];
}

export interface TriggerOptions {
  dataDir: string;
  readWaiting: () => Promise<unknown>;
  /** Open PRs from `shepherd prs --json`; read only when `visualPaths` is set. */
  readPrs?: () => Promise<unknown>;
  readFiles?: (ref: PrRef) => Promise<string[]>;
  visualPaths?: string[];
  /** One line for a problem the sweep continues past. */
  warn?: Warn;
  start: StartBrief;
  dryRun?: boolean;
}

export interface TriggerRow {
  pr: string;
  head: string;
  /** `moved`: the check before the start no longer found this head current, or could not read the PR list to tell. */
  outcome: "would-start" | "started" | "refused" | "already" | "moved";
  dir: string;
}

const sameHead = (a: BriefTarget) => (b: BriefTarget): boolean => a.repo === b.repo && a.number === b.number && a.head === b.head;

/**
 * Re-read right before a gather: an earlier brief in the sweep can take minutes, and the head can move meanwhile.
 * Only heads are compared; a head fixes the changed files, so no file is read again.
 */
async function stillCurrent(options: TriggerOptions, target: BriefTarget): Promise<boolean> {
  if (target.gateId !== VISUAL_PATH_TRIGGER) return autoBriefTargets(WaitingSchema.parse(await options.readWaiting())).some(sameHead(target));
  const open = options.readPrs ? await openPrs(options.readPrs, options.warn) : [];
  return open.some((pr) => sameHead(target)({ ...pr, gateId: target.gateId }));
}

/** One sweep: picks the visual-gate PRs and, with `visualPaths`, the open PRs touching them, and starts a brief for each head not yet briefed. */
export async function runPrVideoTrigger(options: TriggerOptions): Promise<TriggerRow[]> {
  const targets = await sweepTargets(options);
  const rows: TriggerRow[] = [];
  for (const target of targets) {
    const dir = briefDir(options.dataDir, target);
    const row = { pr: `${target.repo}#${target.number}`, head: target.head, dir };
    if (existsSync(join(dir, "brief.json"))) rows.push({ ...row, outcome: "already" });
    else if (options.dryRun) rows.push({ ...row, outcome: "would-start" });
    else if (!(await stillCurrent(options, target))) rows.push({ ...row, outcome: "moved" });
    else rows.push({ ...row, outcome: await options.start(target, dir) });
  }
  return rows;
}

/** Written first, so a brief whose gather fails is not retried on the same head. */
export async function writeBrief(dir: string, target: BriefTarget): Promise<void> {
  await mkdir(dir, { recursive: true });
  const pr = `${target.repo}#${target.number}`;
  const trigger = target.gateId === VISUAL_PATH_TRIGGER ? VISUAL_PATH_TRIGGER : VISUAL_GATE_CLASS;
  const brief = { schema: "explainer.pr-brief/v1", profile: "pr-overview", cut: DECISION_BRIEF_CUT, trigger, pr, head: target.head, gateId: target.gateId };
  await writeFile(join(dir, "brief.json"), `${JSON.stringify(brief, null, 2)}\n`);
}
