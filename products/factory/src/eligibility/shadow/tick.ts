import { buildSha } from "../../build-info.js";
import type { Verbs } from "../../cli-types.js";
import { configPath, loadConfig } from "../../config.js";
import { errorMessage } from "../../narrow.js";
import { activeWorkOrigin } from "../../shepherd/active-work-origin.js";
import { isoWeek } from "../../shepherd/stats.js";
import { createRpcClient, liveSource, type LiveSourceOptions } from "@titan-design/rpc-client";
import { z } from "zod";
import { readLaneTasks, type EligibilityCommands } from "../active-work.js";
import { admitLane, holdsFor, type Admission, type BackPressureLimits, type LaneSignals } from "../back-pressure.js";
import { limitsOf } from "../command.js";
import { laneComponents } from "../lane-components.js";
import { liveLaneSignals } from "../lane-signals.js";
import { adjustRank, type Eligibility } from "../rules.js";
import { readLaneBasis, SheetUnread, type BasisRead } from "../sheets/basis-read.js";
import { sheetSource, type SheetSource } from "../sheets/sheet-source.js";
import { readBacklogEligibility } from "./backlog-read.js";
import { laneShare, shareSlots, type SharedLane } from "./lane-share.js";
import { policyFor, tickPorts, type TickPorts, type WakePorts } from "./tick-ports.js";
import { HOLD_PROVIDERS, type HoldProvider, type TaskHold } from "./providers.js";
import { laneClaim, rowLane, type LoadedRules, type ShadowLane } from "./rule-file.js";
import type { RefusedRow, ShadowRow, WouldDispatchRow } from "./row.js";

/*
 * One shadow wake (TP-5755 S2): every configured lane judged by the same eligibility and admission `dispatch eligible`
 * uses, written as rows. It reads only; nothing here can start, message or spawn an agent.
 */

interface TickInput {
  loaded: LoadedRules;
  verbs: Verbs;
  now: Date;
  wake: string;
  providers?: readonly HoldProvider[];
  ports?: Partial<TickPorts>;
}

interface TickResult {
  rows: ShadowRow[];
  /** Lanes whose tasks or plan could not be read from active-work; each wrote one fail-closed row. */
  unreadLanes: number;
}

interface LaneRead {
  result: Eligibility;
  admission: Admission;
  signals: LaneSignals;
  limits: BackPressureLimits;
  planRead: "rpc" | "file";
  basis: BasisRead["basis"] | "backlog";
}

type LaneBase = Omit<RefusedRow, "kind" | "task" | "stage" | "codes">;

type Eligible = Eligibility["eligible"][number];

const mergeNumbers = (all: readonly Record<string, number>[]): Record<string, number> => all.reduce<Record<string, number>>((merged, numbers) => ({ ...merged, ...numbers }), {});

const TaggedRow = z.object({ id: z.string(), tags: z.array(z.string()).default([]) });

/** The ids of the lane's open tasks, for a lane that narrowing by one tag cannot express; a row without an id sits in no lane. */
async function laneMembers(source: LiveSourceOptions, scope: { initiative: string; tag?: string }, claims: (tags: readonly string[]) => boolean): Promise<ReadonlySet<string>> {
  const client = createRpcClient<EligibilityCommands>(liveSource(source));
  const { tasks } = await client.call("task.list", { slug: scope.initiative, status: "open", ...(scope.tag !== undefined && { tag: scope.tag }) });
  return new Set(tasks.flatMap((row) => TaggedRow.safeParse(row).data ?? []).flatMap((row) => (claims(row.tags) ? [row.id] : [])));
}

const narrowTo = (result: Eligibility, members: ReadonlySet<string>): Eligibility => ({
  eligible: result.eligible.filter((entry) => members.has(entry.task.id)),
  refused: result.refused.filter((entry) => members.has(entry.id)),
});

const isBacklog = (rules: LoadedRules["rules"]): boolean => rules.bets?.source === "backlog";

async function readLane(lane: ShadowLane, input: TickInput, ports: WakePorts, sheets: SheetSource | undefined): Promise<LaneRead> {
  const { verbs, now } = input;
  const source = { origin: activeWorkOrigin(verbs.io.env), ...(verbs.deps.fetch && { fetch: verbs.deps.fetch }) };
  const scope = { initiative: lane.initiative, ...(lane.tag !== null && { tag: lane.tag }) };
  const query = { ...scope, week: isoWeek(now.getTime()), today: now.toISOString().slice(0, 10) };
  const context = { activeRoot: ports.activeRoot, policyFor: policyFor(input.loaded.rules, query.today, ports, lane.initiative), lane, ...(sheets && { sheets }) };
  const claims = laneClaim(lane, input.loaded.rules.lanes);
  const basisRead = isBacklog(input.loaded.rules) ? readBacklogEligibility(source, query, context).then((read) => ({ ...read, basis: "backlog" as const })) : readLaneBasis(source, query, context);
  const [read, laneTasks, members] = await Promise.all([basisRead, readLaneTasks(source, scope), claims && laneMembers(source, scope, claims)]);
  const { planRead, basis } = read;
  const result = members === undefined ? read.result : narrowTo(read.result, members);
  const config = loadConfig(configPath(verbs.io.env));
  const limits = limitsOf(config);
  const signals = await (verbs.deps.laneSignals ?? liveLaneSignals(verbs))({ inLane: (key) => laneTasks.keys.has(key) });
  const admission = admitLane(signals, limits, laneComponents(scope, undefined, config.shepherd?.repos));
  return { result: adjustRank(result, admission.scoreAdjustment), admission, signals, limits, planRead, basis };
}

/** Slots left under the lane's PR limit, or under the repo cap on the resources model; a held lane has none, and an unread count reads as none. */
function freeSlots({ admission, signals, limits }: LaneRead): number {
  if (admission.decision === "hold" || signals.openPrs === undefined) return 0;
  if (signals.resources !== undefined) return admission.repoSlots?.free ?? 0;
  return Math.max(0, limits.laneOpenPrs - signals.openPrs - (signals.mergedNotDeployed ?? 0));
}

/** A provider that cannot answer holds every eligible task, so an outage never reads as permission. */
async function providerHolds(providers: readonly HoldProvider[], lane: ShadowLane, input: TickInput, read: LaneRead): Promise<TaskHold[]> {
  const { eligible } = read.result;
  const ctx = { lane, week: isoWeek(input.now.getTime()), rules: input.loaded.rules, eligible, verbs: input.verbs, now: input.now.getTime(), signals: read.signals, limits: read.limits };
  const holds: TaskHold[] = [];
  for (const provider of providers) {
    try {
      holds.push(...(await provider(ctx)).holds);
    } catch (error) {
      const detail = `hold provider ${provider.name || "(anonymous)"}: ${errorMessage(error)}`;
      holds.push(...eligible.map((entry): TaskHold => ({ task: `${lane.initiative}/${entry.task.id}`, stage: "admission", codes: ["signal-unreadable"], details: [detail] })));
    }
  }
  return holds;
}

function admissionHold(admission: Admission, entry: Eligible, key: string): TaskHold | undefined {
  const holds = holdsFor(admission, entry.task.owner_steps);
  if (holds.length === 0) return undefined;
  const numbers = mergeNumbers(holds.map((hold) => hold.numbers));
  return { task: key, stage: "admission", codes: [...new Set(holds.map((hold) => hold.code))], details: holds.map((hold) => hold.detail), numbers };
}

/** One row per held task: the first stage that held it, with every code from every stage. */
function heldRow(base: LaneBase, key: string, rank: number, holds: TaskHold[]): RefusedRow {
  const details = holds.flatMap((hold) => hold.details ?? []);
  const numbers = mergeNumbers(holds.map((hold) => hold.numbers ?? {}));
  const row: RefusedRow = { ...base, kind: "refused", task: key, stage: holds[0]!.stage, rank, codes: [...new Set(holds.flatMap((hold) => hold.codes))] };
  const next = holds.find((hold) => hold.next !== undefined)?.next;
  const ask = holds.some((hold) => hold.would_ask === true);
  return { ...row, ...(details.length > 0 && { details }), ...(Object.keys(numbers).length > 0 && { numbers }), ...(next && { next }), ...(ask && { would_ask: true }) };
}

function eligibilityRows(base: LaneBase, result: Eligibility): RefusedRow[] {
  return result.refused.map(({ id, refusals }) => ({
    ...base,
    kind: "refused",
    task: `${base.lane.initiative}/${id}`,
    stage: "eligibility",
    codes: [...new Set(refusals.map((refusal) => refusal.code))],
    details: refusals.map((refusal) => refusal.detail),
  }));
}

function candidateRows(base: LaneBase, read: LaneRead, extra: TaskHold[]): ShadowRow[] {
  const free = freeSlots(read);
  const full = read.signals.resources === undefined ? "lane-open-prs" : "repo-open-prs";
  const numbers = read.admission.repoSlots ?? { open: read.signals.openPrs ?? 0, mergedNotDeployed: read.signals.mergedNotDeployed ?? 0, limit: read.limits.laneOpenPrs, free };
  let slot = 0;
  return read.result.eligible.map((entry, at): ShadowRow => {
    const key = `${base.lane.initiative}/${entry.task.id}`;
    const relaxed = entry.relaxed === undefined ? {} : { relaxed: entry.relaxed, strict_codes: entry.strictCodes ?? [] };
    const holds = [admissionHold(read.admission, entry, key), ...extra.filter((hold) => hold.task === key)].filter((hold) => hold !== undefined);
    if (holds.length > 0) return { ...heldRow(base, key, at + 1, holds), ...relaxed };
    if (slot >= free) return { ...base, kind: "refused", task: key, stage: "admission", rank: at + 1, codes: [full], numbers, ...relaxed };
    slot += 1;
    const why = entry.why && { why: entry.why };
    const row: WouldDispatchRow = { ...base, kind: "would-dispatch", task: key, bet: entry.bet?.id ?? null, rank: at + 1, slot, free, class: entry.task.class ?? null, ...why, ...relaxed };
    return row;
  });
}

function laneHoldRow(base: LaneBase, admission: Admission): RefusedRow {
  const holds = admission.holds.filter((hold) => hold.scope === "lane");
  const numbers = mergeNumbers(holds.map((hold) => hold.numbers));
  return { ...base, kind: "refused", task: null, stage: "admission", codes: [...new Set(holds.map((hold) => hold.code))], details: holds.map((hold) => hold.detail), numbers };
}

interface LaneJudged extends SharedLane {
  unread: boolean;
  planRead?: LaneRead["planRead"];
}

/** An initiative active-work withholds from agents is refused before any of its tasks is read, so not even a task key of it reaches a row. */
const ownerOnlyRow = (base: LaneBase): RefusedRow => ({
  ...base,
  kind: "refused",
  task: null,
  stage: "eligibility",
  codes: ["owner-only-initiative"],
  details: ["the initiative is not agent-visible"],
});

/** active-work's agent allow list, or why it could not be read; an unread list shows no lane. */
type AgentLanes = { read: ReadonlySet<string>; via?: "rpc" | "file" } | { unread: string };

async function readAgentLanes(ports: WakePorts, lanes: readonly ShadowLane[]): Promise<AgentLanes> {
  try {
    const { lanes: visible, read } = await ports.agentLanes(lanes.map((lane) => lane.initiative));
    return { read: visible, via: read };
  } catch (error) {
    return { unread: errorMessage(error) };
  }
}

const unreadRow = (base: LaneBase, detail: string): LaneJudged => {
  const row: RefusedRow = { ...base, kind: "refused", task: null, stage: "admission", codes: ["signal-unreadable"], details: [detail] };
  return { rows: [row], unread: true };
};

/** A lane whose sheet does not parse is refused whole: judging it against no bets would read as a silent fallback. */
const sheetUnreadRow = (base: LaneBase, detail: string): RefusedRow => ({ ...base, kind: "refused", task: null, stage: "eligibility", codes: ["sheet-unreadable"], details: [detail] });

const sheetBase = (base: LaneBase, sheets: SheetSource | undefined): LaneBase => ({ ...base, basis: "proposed-sheet", ...(sheets?.pinnedWeek !== undefined && { sheet_week: sheets.pinnedWeek }) });

async function laneRows(lane: ShadowLane, input: TickInput, at: string, ports: WakePorts, agentLanes: AgentLanes, sheets?: SheetSource): Promise<LaneJudged> {
  const base: LaneBase = { v: 1, wake: input.wake, at, lane: rowLane(lane), week: isoWeek(input.now.getTime()), basis: isBacklog(input.loaded.rules) ? "backlog" : "selected" };
  if ("unread" in agentLanes) return unreadRow(base, `active-work inventory: ${agentLanes.unread}`);
  if (!agentLanes.read.has(lane.initiative)) return { rows: [ownerOnlyRow(base)], unread: false };
  let read: LaneRead;
  try {
    read = await readLane(lane, input, ports, sheets);
  } catch (error) {
    if (error instanceof SheetUnread) return { rows: [sheetUnreadRow(sheetBase(base, sheets), error.message)], unread: false };
    return unreadRow(base, `active-work: ${errorMessage(error)}`);
  }
  const rowBase = read.basis === "proposed-sheet" ? sheetBase(base, sheets) : base;
  const extra = await providerHolds(input.providers ?? HOLD_PROVIDERS, lane, input, read);
  const rows: ShadowRow[] = [...eligibilityRows(rowBase, read.result), ...candidateRows(rowBase, read, extra)];
  if (read.admission.decision === "hold" && read.result.eligible.length === 0) rows.push(laneHoldRow(rowBase, read.admission));
  const share = laneShare(lane, read.signals, input.loaded.rules.rank);
  return { rows, unread: false, planRead: read.planRead, ...(share && { share }) };
}

const wakePlanRead = (reads: readonly LaneJudged["planRead"][]): { plan_read?: "rpc" | "file" } =>
  reads.includes("file") ? { plan_read: "file" } : reads.includes("rpc") ? { plan_read: "rpc" } : {};

/** Every row of one wake, the wake row first; reads only and writes nothing. */
export async function shadowTick(input: TickInput): Promise<TickResult> {
  const at = input.now.toISOString();
  const { rules, hash } = input.loaded;
  const ports = tickPorts(input.verbs, input.ports ?? {}, rules);
  const agentLanes = rules.lanes.length === 0 ? { read: new Set<string>() } : await readAgentLanes(ports, rules.lanes);
  const sheets = rules.bets?.source === "selected-then-sheet" ? sheetSource({ ...rules.bets, source: rules.bets.source }) : undefined;
  const judged: LaneJudged[] = [];
  for (const lane of rules.lanes) judged.push(await laneRows(lane, input, at, ports, agentLanes, sheets));
  const reads = { ...wakePlanRead(judged.map((lane) => lane.planRead)), ...("via" in agentLanes && { visibility_read: agentLanes.via }) };
  const rankUnread = ports.facts.unread();
  const unreadField = rankUnread.length > 0 && { rank_unread: rankUnread };
  const wake: ShadowRow = { v: 1, kind: "wake", wake: input.wake, at, build: buildSha(), rule_hash: hash, lanes: rules.lanes.length, ...reads, ...unreadField };
  return { rows: [wake, ...shareSlots(judged)], unreadLanes: judged.filter((lane) => lane.unread).length };
}
