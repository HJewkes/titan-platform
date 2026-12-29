import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseIntentDigest, TaskSchema, type IntentLine, type Task } from "@titan-design/pm";
import { createRpcClient, liveSource, type LiveSourceOptions } from "@titan-design/rpc-client";
import type { Verbs } from "../../cli-types.js";
import { EXIT } from "../../exit-codes.js";
import { errorMessage } from "../../narrow.js";
import { LIST_FILTER, watchRows } from "../../shepherd/watch-rows.js";
import type { RankFacts } from "../rank.js";
import { defaultDigestDir } from "../sheets/sheet-dir.js";
import type { RuleFile } from "./rule-file.js";

/*
 * What rank v2 reads beyond a lane's own tasks (TP-6967): the initiative's whole open backlog, the owner-intent digests
 * and Shepherd's stalled runs. An unread digest or run list lifts nothing and is named on the wake row; an unread backlog
 * throws, so the lane fails closed.
 */

/** A Shepherd run still going that reads as stalled. */
interface StalledRun {
  runId: string;
  /** `owner/repo#n`; absent on a run with no pull request yet. */
  pr?: string;
}

export type StalledRunRead = () => Promise<readonly StalledRun[]>;

/** Reads Shepherd's unfinished runs from the factory's own store; reads only. */
export function liveStalledRuns(verbs: Verbs): StalledRunRead {
  return async () => {
    let stalled: StalledRun[] | undefined;
    await verbs.withHost(async (host, routes) => {
      if (!routes.shepherd) throw new Error("this host was opened without the shepherd routes");
      const rows = await watchRows(host, routes.shepherd, LIST_FILTER.active);
      stalled = rows.filter((row) => row.stalled !== null).map((row) => ({ runId: row.runId, ...(row.pr !== null && { pr: `${row.repo}#${row.pr}` }) }));
      return EXIT.OK;
    });
    if (stalled === undefined) throw new Error("Shepherd's runs could not be read");
    return stalled;
  };
}

const PR_REF = /[\w.-]+\/[\w.-]+#\d+/g;

/** Every pull request the task names in full, and its text for run ids. A bare `#n` names no repo, so it is not read. */
function namedRefs(task: Task): { prs: ReadonlySet<string>; text: string } {
  const filedFrom = typeof task.source_ref === "object" ? task.source_ref.from_pr : undefined;
  const text = [task.title, task.done_when, task.notes, filedFrom].filter((part) => part !== undefined).join("\n");
  return { prs: new Set((text.match(PR_REF) ?? []).map((ref) => ref.toLowerCase())), text };
}

/** How many of the stalled runs each task names, by task key; a task that names none has no entry. */
export function stalledRunsNamed(initiative: string, tasks: readonly Task[], runs: readonly StalledRun[]): Map<string, number> {
  const counts = new Map<string, number>();
  if (runs.length === 0) return counts;
  for (const task of tasks) {
    const { prs, text } = namedRefs(task);
    const named = runs.filter((run) => (run.pr !== undefined && prs.has(run.pr.toLowerCase())) || text.includes(run.runId)).length;
    if (named > 0) counts.set(`${initiative}/${task.id}`, named);
  }
  return counts;
}

/** The sections that state what the owner wants; a quote ruled out, superseded or still a question gives no direction. */
const DIRECTION_SECTIONS: ReadonlySet<IntentLine["section"]> = new Set<IntentLine["section"]>(["Standing direction", "Reasons", "Taste"]);

const TASK_ID = /\b[A-Z][A-Z0-9]*-\d+\b/g;

/** The digest's lines that still give direction; undefined when it cannot be read or does not parse. */
function directionLines(file: string): IntentLine[] | undefined {
  try {
    const digest = parseIntentDigest(readFileSync(file, "utf8"));
    return digest.ok ? digest.lines.filter((line) => DIRECTION_SECTIONS.has(line.section) && line.superseded_by === undefined) : undefined;
  } catch {
    return undefined;
  }
}

interface IntentRead {
  /** The latest date a digest line quoted each bare task id; ids carry their initiative's prefix, so one id is one task. */
  dates: ReadonlyMap<string, string>;
  unread: string[];
}

function readIntent(digestDir: string | undefined): IntentRead {
  const dates = new Map<string, string>();
  const unread: string[] = [];
  if (digestDir === undefined) return { dates, unread };
  let files: string[];
  try {
    files = readdirSync(digestDir).filter((file) => file.endsWith(".md")).sort();
  } catch {
    return { dates, unread: ["owner-intent digest dir"] };
  }
  for (const file of files) {
    const lines = directionLines(join(digestDir, file));
    if (lines === undefined) unread.push(`owner-intent digest ${file}`);
    for (const { quote, date } of lines ?? []) {
      for (const id of quote.match(TASK_ID) ?? []) if ((dates.get(id) ?? "") < date) dates.set(id, date);
    }
  }
  return { dates, unread };
}

type BacklogCommands = { "task.list": { args: { slug: string; status: "open" }; result: { tasks: unknown[] } } };

const backlogClient = (source: LiveSourceOptions) => createRpcClient<BacklogCommands>(liveSource(source));

/** Every open task of the initiative, whatever its tags, so a dependent outside the lane still counts. */
export async function readInitiativeOpenTasks(source: LiveSourceOptions, initiative: string): Promise<Task[]> {
  const { tasks } = await backlogClient(source).call("task.list", { slug: initiative, status: "open" });
  return tasks.flatMap((row) => TaskSchema.safeParse(row).data ?? []);
}

type LaneRankFacts = Omit<RankFacts, "initiative" | "today">;

/** One wake's facts: each source is read at most once, and only when a lane first asks. */
export interface WakeFacts {
  /** Undefined when the rule file does not rank. */
  forInitiative: (initiative: string) => Promise<LaneRankFacts | undefined>;
  /** The rank inputs that could not be read, by name; empty when every one was, or none was asked for. */
  unread: () => string[];
}

const digestDirOf = ({ bets }: RuleFile): string | undefined => bets?.digestDir ?? (bets?.sheetDir === undefined ? undefined : defaultDigestDir(bets.sheetDir));

export function wakeFacts(rules: RuleFile, source: LiveSourceOptions, readStalled: StalledRunRead): WakeFacts {
  const unread: string[] = [];
  const readRankSources = async () => {
    const intent = readIntent(digestDirOf(rules));
    unread.push(...intent.unread);
    const stalled = await readStalled().catch((error: unknown) => (unread.push(`stalled runs: ${errorMessage(error)}`), []));
    return { dates: intent.dates, stalled };
  };
  let rankSources: ReturnType<typeof readRankSources> | undefined;
  const read = async (initiative: string): Promise<LaneRankFacts | undefined> => {
    if (rules.rank === undefined) return undefined;
    const openTasks = await readInitiativeOpenTasks(source, initiative);
    const { dates, stalled } = await (rankSources ??= readRankSources());
    const intentDates = new Map([...dates].map(([id, date]) => [`${initiative}/${id}`, date]));
    return { openTasks, intentDates, stalledRuns: stalledRunsNamed(initiative, openTasks, stalled) };
  };
  const byInitiative = new Map<string, Promise<LaneRankFacts | undefined>>();
  const forInitiative: WakeFacts["forInitiative"] = (initiative) => {
    const known = byInitiative.get(initiative) ?? read(initiative);
    byInitiative.set(initiative, known);
    return known;
  };
  return { forInitiative, unread: () => [...unread] };
}
