import type { Command } from "commander";
import type { LiveSourceOptions } from "@titan-design/rpc-client";
import type { Verbs } from "../cli-types.js";
import { configPath, loadConfig } from "../config.js";
import { EXIT } from "../exit-codes.js";
import { errorMessage } from "../narrow.js";
import { activeWorkOrigin } from "../shepherd/active-work-origin.js";
import { isoWeek } from "../shepherd/stats.js";
import { readEligibility, readLaneTasks } from "./active-work.js";
import { admitLane, filingFlow, holdsFor, limitsOf, type Admission, type BackPressureLimits, type Filing, type LaneSignalRead, type LaneSignals, type ResourceSignals } from "./back-pressure.js";
import { laneComponents } from "./lane-components.js";
import { liveLaneSignals } from "./lane-signals.js";
import { explainRank, RankSchema, type RankFacts } from "./rank.js";
import { adjustRank, rankEligible, type Eligibility } from "./rules.js";
import { registerShadowVerbs } from "./shadow/command.js";
import { liveStalledRuns, readInitiativeOpenTasks, stalledRunsNamed, type StalledRunRead } from "./shadow/rank-facts.js";

interface EligibleOptions {
  initiative: string;
  week?: string;
  tag?: string;
  json?: boolean;
  /** `true` for every task, or the one task id to explain. */
  explain?: true | string;
}

interface LaneReport {
  lane: { initiative: string; tag: string | null };
  /** The components a deploy stall or red main must hit to hold the lane; null when unmapped, which means every one. */
  dependsOn: readonly string[] | null;
  decision: Admission["decision"];
  holds: Admission["holds"];
  limits: BackPressureLimits;
  /** Every signal as a count, null where it was unread. */
  signals: Record<string, number | null>;
  /** The signals whose source could not be read; each also holds the lane or its gate-creating work. */
  unread: string[];
  filing: Filing;
  /** The task the dispatcher would take first, or null when the lane holds or no eligible task is free of holds. */
  next: string | null;
}

const ISO_WEEK = /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/;

/** Counts only, never repo names or causes, so the line is safe to paste into a public pull request. */
function signalCounts(signals: LaneSignals): LaneReport["signals"] {
  return {
    openPrs: signals.openPrs ?? null,
    mergedNotDeployed: signals.mergedNotDeployed ?? null,
    ownerQueue: signals.ownerQueue ?? null,
    reviewerAccounts: signals.reviewers?.accounts ?? null,
    reviewersExhausted: signals.reviewers?.exhausted ?? null,
    deployCauses: signals.deployStall?.length ?? null,
    redMainRepos: signals.redMain?.length ?? null,
    ...(signals.resources && resourceCounts(signals.resources)),
  };
}

/** Machine-wide readings, so an admitted lane shows how close each is to a hold. */
function resourceCounts({ cpuSomeAvg60, memory, headless, accounts, actionsQueue, repoOpenPrs }: ResourceSignals): LaneReport["signals"] {
  const queues = actionsQueue?.flatMap(({ queue }) => (queue ? [queue] : []));
  const [longest] = [...(queues ?? [])].sort((a, b) => b.queued - a.queued || b.oldestMinutes - a.oldestMinutes);
  return {
    cpuSomeAvg60: cpuSomeAvg60 ?? null,
    freeMemoryPct: memory?.freePct ?? null,
    memoryPressureLevel: memory?.pressureLevel ?? null,
    headless: headless ?? null,
    accounts: accounts?.length ?? null,
    accountsUnread: accounts?.filter((account) => account.usedPct === undefined).length ?? null,
    queuedRuns: longest?.queued ?? null,
    queuedMinutes: longest?.oldestMinutes ?? null,
    reposQueueUnread: actionsQueue && queues ? actionsQueue.length - queues.length : null,
    repoOpenPrs: repoOpenPrs ? Math.max(0, ...Object.values(repoOpenPrs)) : null,
  };
}

function refusalCounts(result: Eligibility): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { refusals } of result.refused) {
    for (const code of new Set(refusals.map((refusal) => refusal.code))) counts[code] = (counts[code] ?? 0) + 1;
  }
  return counts;
}

const heldCodes = (lane: Admission, entry: Eligibility["eligible"][number]): string[] => [...new Set(holdsFor(lane, entry.task.owner_steps).map((hold) => hold.code))];

function report(result: Eligibility, week: string, lane: LaneReport, admission: Admission): Record<string, unknown> {
  const shown = (entry: Eligibility["eligible"][number]) => ({ id: entry.task.id, bet: entry.bet?.id ?? null, class: entry.task.class ?? null, created: entry.task.created });
  return {
    admission: lane,
    week,
    eligible: result.eligible.map((entry) => ({ ...shown(entry), held: heldCodes(admission, entry), ...(entry.why && { why: entry.why }) })),
    refused: result.refused,
    counts: { eligible: result.eligible.length, refused: result.refused.length, byCode: refusalCounts(result) },
  };
}

function laneLines(lane: LaneReport): string[] {
  const name = lane.lane.tag === null ? lane.lane.initiative : `${lane.lane.initiative}/${lane.lane.tag}`;
  const codes = [...new Set(lane.holds.map((hold) => hold.code))];
  const flow = lane.filing.weeks.map((week) => `${week.week} in=${week.inflow} out=${week.outflow}`).join(", ");
  return [
    `lane ${name}: ${lane.decision}${codes.length ? ` (${codes.join(",")})` : ""}; next ${lane.next ?? "none"}`,
    `depends on ${lane.dependsOn?.join(",") ?? "everything (unmapped)"}`,
    `signals ${Object.entries(lane.signals).map(([key, n]) => `${key}=${n ?? "unread"}`).join(" ")} unread=${lane.unread.join(",") || "none"}`,
    ...lane.holds.map((hold) => `hold ${hold.code} ${hold.scope} ${Object.entries(hold.numbers).map(([key, n]) => `${key}=${n}`).join(" ")}${hold.detail ? `: ${hold.detail}` : ""}`),
    `filing ${lane.filing.paused ? "paused" : "open"}${flow ? ` (${flow})` : ""}`,
  ];
}

const refusedLine = ({ id, refusals }: Eligibility["refused"][number]): string => `refused ${id} ${refusals.map((refusal) => refusal.code).join(",")}`;

function text(result: Eligibility, week: string, lane: LaneReport, admission: Admission): string {
  const counts = Object.entries(refusalCounts(result)).map(([code, n]) => `${code}=${n}`);
  const lines = [...laneLines(lane), `week ${week}: ${result.eligible.length} eligible, ${result.refused.length} refused${counts.length ? ` (${counts.join(" ")})` : ""}`];
  for (const entry of result.eligible) {
    const held = heldCodes(admission, entry);
    lines.push(`eligible ${entry.task.id} ${entry.bet?.id ?? "-"} ${entry.task.class ?? "-"} ${entry.task.created}${held.length ? ` held=${held.join(",")}` : ""}`);
    if (entry.why) lines.push(`why ${explainRank(entry.task.id, entry.why)}`);
  }
  lines.push(...result.refused.map(refusedLine));
  return `${lines.join("\n")}\n`;
}

class UnknownTask extends Error {}

/** The result narrowed to the one task `--explain` names. */
function only(result: Eligibility, id: string): Eligibility {
  const named = { eligible: result.eligible.filter((entry) => entry.task.id === id), refused: result.refused.filter((entry) => entry.id === id) };
  if (named.eligible.length + named.refused.length === 0) throw new UnknownTask(`${id} is not an open task of this lane`);
  return named;
}

type Query = { week: string; today: string };

/** What the shadow tick ranks the lane on, less the owner-intent quotes, whose digest dir only a rule file names; unread runs lift nothing. */
async function explainFacts(source: LiveSourceOptions, initiative: string, today: string, readStalled: StalledRunRead): Promise<RankFacts> {
  const [openTasks, stalled] = await Promise.all([readInitiativeOpenTasks(source, initiative), readStalled().catch(() => [])]);
  return { initiative, today, openTasks, stalledRuns: stalledRunsNamed(initiative, openTasks, stalled) };
}

/** The lane's eligibility; under `--explain`, re-ordered by rank v2 at its starting weights. */
async function readResult(source: LiveSourceOptions, lane: { initiative: string; tag?: string }, query: Query, readStalled: StalledRunRead | undefined): Promise<Eligibility> {
  const [result, facts] = await Promise.all([readEligibility(source, { ...lane, ...query }), readStalled && explainFacts(source, lane.initiative, query.today, readStalled)]);
  return facts === undefined ? result : { ...result, eligible: rankEligible(result.eligible, facts, RankSchema.parse({})) };
}

const laneSignalsOf = (verbs: Verbs): LaneSignalRead => verbs.deps.laneSignals ?? liveLaneSignals(verbs);

async function judge(opts: EligibleOptions, verbs: Verbs, query: Query, now: number): Promise<string> {
  const source = { origin: activeWorkOrigin(verbs.io.env), ...(verbs.deps.fetch && { fetch: verbs.deps.fetch }) };
  const lane = { initiative: opts.initiative, ...(opts.tag !== undefined && { tag: opts.tag }) };
  const [read, laneTasks] = await Promise.all([readResult(source, lane, query, opts.explain === undefined ? undefined : liveStalledRuns(verbs)), readLaneTasks(source, lane)]);
  const config = loadConfig(configPath(verbs.io.env));
  const limits = limitsOf(config);
  const signals = await laneSignalsOf(verbs)({ inLane: (key) => laneTasks.keys.has(key) });
  const components = laneComponents(lane, undefined, config.shepherd?.repos);
  const admission = admitLane(signals, limits, components);
  const result = adjustRank(read, admission.scoreAdjustment);
  const next = admission.decision === "admit" ? (result.eligible.find((entry) => heldCodes(admission, entry).length === 0)?.task.id ?? null) : null;
  const laneReport: LaneReport = {
    lane: { initiative: opts.initiative, tag: opts.tag ?? null },
    dependsOn: components ?? null,
    ...admission,
    limits,
    signals: signalCounts(signals),
    unread: Object.keys(signals.unread),
    filing: filingFlow(laneTasks.tasks, now, limits.inflowWeeks),
    next,
  };
  const shown = typeof opts.explain === "string" ? only(result, opts.explain) : result;
  return opts.json ? `${JSON.stringify(report(shown, query.week, laneReport, admission))}\n` : text(shown, query.week, laneReport, admission);
}

async function run(opts: EligibleOptions, verbs: Verbs): Promise<number> {
  const { io } = verbs;
  if (opts.week !== undefined && !ISO_WEEK.test(opts.week)) {
    io.stderr("error: --week must be an ISO week such as 2026-W47\n");
    return EXIT.USAGE;
  }
  const now = new Date();
  const query = { week: opts.week ?? isoWeek(now.getTime()), today: now.toISOString().slice(0, 10) };
  try {
    io.stdout(await judge(opts, verbs, query, now.getTime()));
    return EXIT.OK;
  } catch (error) {
    io.stderr(`error: ${errorMessage(error)}\n`);
    return error instanceof UnknownTask ? EXIT.USAGE : EXIT.UNAVAILABLE;
  }
}

/** `titan-factory dispatch eligible`: a read-only dry run of the selection policy and the lane's back-pressure over one initiative's tasks. */
export function registerDispatch(program: Command, verbs: Verbs): void {
  const dispatch = program.command("dispatch").description("the dispatcher's selection policy (PROPOSAL 2.2) and back-pressure (2.3)");
  dispatch
    .command("eligible")
    .description("whether the lane admits new work and why not, then the open tasks the dispatcher may take this week in dispatch order, and every refused task with its reason codes; reads only")
    .requiredOption("--initiative <slug>", "the initiative whose tasks and plan are read")
    .option("--week <YYYY-Www>", "the ISO week whose selected bets apply (default: this week, UTC)")
    .option("--tag <tag>", "only tasks carrying this tag (a lane, such as console)")
    .option("--explain [id]", "order by rank v2 (shadow) at its starting weights, without owner-intent quotes, and print each task's score components, or only the named task")
    .option("--json", "print { admission, week, eligible, refused, counts } as JSON")
    .action(async (opts: EligibleOptions) => verbs.setExit(await run(opts, verbs)));
  registerShadowVerbs(dispatch, verbs, { config: () => loadConfig(configPath(verbs.io.env)), laneSignals: laneSignalsOf(verbs) });
}
