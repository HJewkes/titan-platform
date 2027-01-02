import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import type { ArPorts, ImplementRequest } from "@titan-design/autoresearch";
import { dispatchToAgentChat, listAgents, resumeAgent, type AgentRow } from "@titan-design/agent-dispatch";
import { resolveLimits, type ParsedLimits } from "@titan-design/agent-dispatch/limits";
import { createWorktreeAllocator, type WorktreeAllocator } from "@titan-design/worktree";
import { z } from "zod";
import { redactForEvidence } from "../redact.js";
import { ANSWER_FENCE, awaitAgent, awaitTurn, finalOf, hasResponded, rosterRow, transcriptEnd, type AgentChat, type AgentResult } from "./agent-run.js";
import { loadWaitPort, staggerLatch, type LoadWaitOptions } from "./load-wait.js";
import { plannerResumeBrief, plannerSpawnBrief } from "./planner-brief.js";
import { execGit } from "./ratchet.js";
import { beforeSend, heldTree, moveHeld, turnEnded, whileHeld, type HeldTree, type Hold } from "./tree-hold.js";

export interface ArAgentsOptions {
  /** The target repo checkout idea trees are cut from. */
  clone: string;
  /** The target's name and adapter directory, which the planner's brief points it at. */
  target: { name: string; adapterDir: string };
  agentChat: AgentChat;
  /** The agents account's Claude config directory; every spawn runs on it. */
  configDir: string;
  /** Recorded on each implementer as its `account`. */
  account: string;
  profiles: { implementer: string; planner: string };
  /** The planner only reads, so it sits in a checkout no lane writes to. */
  plannerCwd: string;
  /** Read before every spawn or resume; a closed pool or profile refuses it. */
  limits: { pool: string; read: () => ParsedLimits };
  load: LoadWaitOptions;
  now?: () => Date;
  /** Told when an implementer cannot adopt its idea tree, and when a release fails or discards uncommitted files; defaults to `console.warn`. */
  warn?: (message: string) => void;
}

type AgentPorts = Pick<ArPorts, "allocTree" | "releaseTree" | "implement" | "plan" | "loadWait">;
type From = { path?: string; offset: number };
type Done = AgentResult & { name: string };

interface Host {
  options: ArAgentsOptions;
  chat: AgentChat;
  allocator: WorktreeAllocator;
  stagger: (tag: string) => ReturnType<typeof staggerLatch>;
}

const FinalImplementSchema = z.object({ head: z.string().min(1), lesson: z.string().optional() });
const BRANCH_PREFIX = "ar/";

/** Peer names are capped at 64 lowercase characters, so the run id is folded to a fixed tag. */
const runTag = (runId: string): string => createHash("sha256").update(runId).digest("hex").slice(0, 8);
export const plannerName = (runId: string): string => `ar-${runTag(runId)}-planner`;
/** Names its base too: an idea tried again after the ratchet moved gets a new tree, since the allocator would adopt its old branch at the old head. */
const treeName = (runId: string, ideaId: string, base: string): string => `ar-${runTag(runId)}-${ideaId}-${base.slice(0, 12)}`;
const implementerName = (tag: string, round: number, ideaId: string): string => `ar-${tag}-r${round}-${ideaId}`.toLowerCase();
const inside = (path: string, tree: string): boolean => path === tree || path.startsWith(tree + sep);

const run = promisify(execFile);
const worktreeSupport = new Map<string, Promise<boolean>>();

/** An agent-chat older than `agent spawn --worktree` refuses the flag, so it is read from the CLI's help once per binary. */
function supportsWorktree(chat: AgentChat): Promise<boolean> {
  const known = worktreeSupport.get(chat.bin);
  if (known !== undefined) return known;
  const probed = run(chat.bin, ["agent", "spawn", "--help"], { timeout: chat.timeoutMs }).then(
    ({ stdout }) => /(^|\s)--worktree\b/.test(stdout),
    () => false,
  );
  worktreeSupport.set(chat.bin, probed);
  return probed;
}

const warn = (host: Host, message: string): void => (host.options.warn ?? console.warn)(message);

async function adoptable(host: Host, name: string, worktree: string | undefined): Promise<{ worktree?: string }> {
  if (worktree === undefined) return {};
  if (await supportsWorktree(host.chat)) return { worktree };
  warn(host, `[no-adopt] ${host.chat.bin} has no agent spawn --worktree, so ${name} gets a fresh worktree, not ${worktree}`);
  return {};
}

function admit(host: Host, profile: string): void {
  const { limits, now } = host.options;
  const resolved = resolveLimits(limits.read(), { pool: limits.pool, profile, now: now?.() ?? new Date() });
  if (!resolved.open) throw new Error(`[limits] ${resolved.reason}`);
}

/** A name already on the roster is a spawn a restarted host already sent, so it is joined, not sent twice. */
async function spawnOrJoin(host: Host, name: string, profile: string, cwd: string, brief: string, worktree?: string): Promise<void> {
  if ((await rosterRow(host.chat, name)) !== undefined) return;
  await beforeSend(() => admit(host, profile));
  const { options, chat } = host;
  const request = { agentChatBinPath: chat.bin, peerName: name, profile, brief, cwd, configDir: options.configDir, ...(await adoptable(host, name, worktree)) };
  await dispatchToAgentChat(request, chat.timeoutMs, [options.profiles.implementer, options.profiles.planner]);
}

/** A live row is a resume a restarted host already sent, so it is joined rather than resumed twice. A caller's own `live` row is joined even if the agent has exited since. */
async function resumeOrJoin(host: Host, name: string, profile: string, message: string, live?: AgentRow): Promise<From> {
  const row = live ?? (await rosterRow(host.chat, name));
  if (row === undefined) throw new Error(`[resume] ${name} is not on the roster`);
  const from = transcriptEnd(row);
  if (row.presence !== "exited") return from;
  await beforeSend(() => admit(host, profile));
  await resumeAgent(host.chat.bin, name, message, host.chat.timeoutMs);
  return from;
}

async function untilResponded(host: Host, name: string, responded: () => void, signal: AbortSignal): Promise<void> {
  while (!(await hasResponded(host.chat, name))) await sleep(host.chat.pollMs, undefined, { signal });
  responded();
}

function implementBrief(input: ImplementRequest): string {
  return `${input.brief}\n\nWork in ${input.tree}, on top of ${input.base}. Commit there, then end with ${ANSWER_FENCE}: {"head": "<commit sha>", "lesson": "<one line>"}.`;
}

const holding = <T>(host: Host, hold: Hold, at: string, work: () => Promise<T>, row?: AgentRow): Promise<T> =>
  whileHeld({ clone: host.options.clone, chat: host.chat, warn: (message) => warn(host, message) }, hold, at, work, row);

async function explore(host: Host, input: ImplementRequest, signal: AbortSignal): Promise<Done> {
  const tag = runTag(input.runId);
  const name = implementerName(tag, input.round, input.idea.id);
  // The latch is claimed before the hold's git calls, so the round's first caller stays its first lane.
  return host.stagger(tag)(input.round, (responded) => holding(host, { agent: name, tree: input.tree, from: { offset: 0 } }, input.tree, async () => {
    // The implementer profile isolates in a worktree, which ignores cwd and cuts from the clone's default branch; adopting the tree keeps the work at the ratchet head.
    await spawnOrJoin(host, name, host.options.profiles.implementer, input.tree, implementBrief(input), input.tree);
    await untilResponded(host, name, responded, signal);
    return { name, ...(await awaitAgent(host.chat, name, signal)) };
  }));
}

/** An agent that adopted the idea tree already sits in it; one with another home has the tree, already at the ratchet head, moved there for the turn and back once it has exited. */
async function exploit(host: Host, input: ImplementRequest & { resumeFrom: string }, signal: AbortSignal): Promise<Done> {
  const name = input.resumeFrom;
  const row = await rosterRow(host.chat, name);
  if (row === undefined) throw new Error(`[resume] ${name} is not on the roster`);
  const at = existsSync(input.tree) ? input.tree : row.cwd;
  const from = transcriptEnd(row);
  return holding(host, { agent: name, tree: input.tree, from }, at, async () => {
    if (at !== row.cwd) await beforeSend(() => moveHome(host, name, at, row.cwd));
    await host.stagger(runTag(input.runId))(input.round, async (responded) => {
      await resumeOrJoin(host, name, host.options.profiles.implementer, implementBrief(input), row.presence === "exited" ? undefined : row);
      await untilResponded(host, name, responded, signal);
    });
    return { name, ...(await awaitAgent(host.chat, name, signal, from)) };
  }, row);
}

async function moveHome(host: Host, name: string, tree: string, home: string): Promise<void> {
  if (existsSync(home)) throw new Error(`[tree-occupied] ${home} exists, so ${name}'s tree cannot be re-created there`);
  await moveHeld(host.options.clone, tree, home);
}

async function implement(host: Host, input: ImplementRequest, signal: AbortSignal) {
  const resumeFrom = input.fork === "exploit" ? input.resumeFrom : undefined;
  const done = resumeFrom === undefined ? await explore(host, input, signal) : await exploit(host, { ...input, resumeFrom }, signal);
  const usage = done.usage;
  return {
    ...FinalImplementSchema.parse(done.final),
    agent: done.name,
    ...(done.row.sessionId === "" ? {} : { sessionId: done.row.sessionId }),
    mode: resumeFrom === undefined ? ("spawn" as const) : ("resume" as const),
    ...(resumeFrom === undefined ? {} : { resumedFrom: resumeFrom }),
    account: host.options.account,
    usd: usage.usd,
    usage,
  };
}

/** Round 1 spawns the planner; later rounds resume the same agent so its prompt prefix is read from cache. */
async function plan(host: Host, input: Parameters<ArPorts["plan"]>[0], signal: AbortSignal) {
  const name = plannerName(input.runId);
  const { profiles, plannerCwd, clone, target } = host.options;
  let from: From = { offset: 0 };
  if (input.mode === "spawn") await spawnOrJoin(host, name, profiles.planner, plannerCwd, plannerSpawnBrief({ ...target, clone }, input));
  else from = await resumeOrJoin(host, name, profiles.planner, plannerResumeBrief(input));
  const turn = await awaitTurn(host.chat, name, signal, from);
  const session = turn.row.sessionId === "" ? {} : { sessionId: turn.row.sessionId };
  return { ...answerOf(name, turn.text), agent: name, ...session, mode: input.mode, usage: turn.usage };
}

/** An answer with no JSON is reported, not thrown, so the workflow can resume the planner with the error as its miss. */
function answerOf(name: string, text: string | undefined): { ops: unknown } | { ops: Record<string, never>; malformed: string } {
  try {
    return { ops: finalOf(name, text) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.startsWith("[final-message]")) throw error;
    return { ops: {}, malformed: message };
  }
}

async function allocTree(host: Host, input: Parameters<ArPorts["allocTree"]>[0]) {
  const allocation = await host.allocator.allocate({ agentName: treeName(input.runId, input.ideaId, input.base), baseCwd: host.options.clone });
  const { worktree, branch } = allocation.ref;
  if (!worktree || !branch) throw new Error(`[alloc] the allocator returned no tree for ${input.ideaId}`);
  if (!allocation.ref.reused) await execGit(["reset", "--quiet", "--hard", input.base], worktree);
  return { tree: worktree, branch };
}

/** Why the tree may not go: a live agent in it by path, or the agent it is held for by name, wherever its row says it is. */
async function heldBy({ chat }: Host, tree: string, held: HeldTree | undefined): Promise<string | undefined> {
  const rows = await listAgents(chat.bin, chat.timeoutMs);
  const paths = [tree, ...(held === undefined ? [] : [held.path])];
  const holder = rows.find((row) => row.presence !== "exited" && (row.name === held?.hold.agent || paths.some((path) => inside(row.cwd, path))));
  if (holder !== undefined) return `[tree-live] ${tree} is the cwd of live agent ${holder.name}`;
  if (held === undefined || turnEnded(rows.find((row) => row.name === held.hold.agent), held.hold)) return undefined;
  return `[tree-held] ${tree} is held at ${held.path} for ${held.hold.agent}, whose turn is not confirmed ended`;
}

/** The roster can lag an agent that has just exited, so a held tree is read once more before it is refused. */
async function assertUnheld(host: Host, tree: string, held: HeldTree | undefined, signal: AbortSignal): Promise<void> {
  if ((await heldBy(host, tree, held)) === undefined) return;
  await sleep(host.chat.pollMs, undefined, { signal });
  const refusal = await heldBy(host, tree, held);
  if (refusal !== undefined) throw new Error(refusal);
}

/** Only committed work was judged, so files a blocked implementer left uncommitted go with the checkout. */
async function removeCheckout(host: Host, path: string): Promise<void> {
  const dirty = (await execGit(["status", "--porcelain"], path)).split("\n").filter(Boolean).length;
  if (dirty > 0) warn(host, `[release] ${path} is removed with ${dirty} uncommitted path(s) discarded`);
  await execGit(["worktree", "remove", "--force", path], host.options.clone);
}

/** Parks the tree: never while a live agent works in it, and the branch is always kept. */
async function parkTree(host: Host, tree: string, signal: AbortSignal): Promise<void> {
  const { clone } = host.options;
  const held = await heldTree(clone, tree);
  await assertUnheld(host, tree, held, signal);
  if (held !== undefined) await execGit(["worktree", "unlock", held.path], clone);
  const path = held?.path ?? tree;
  if (existsSync(path)) await removeCheckout(host, path);
  const ref = { branch: `${BRANCH_PREFIX}${basename(tree)}`, worktree: tree, gitRoot: await execGit(["rev-parse", "--show-toplevel"], clone) };
  const released = await host.allocator.release({}, { ref }, { keepBranch: true });
  if (!released.released) throw new Error(`[release] ${released.refusal}`);
}

/** The record keeps the message as an answer, not a step error the route would redact, so it is redacted here. */
async function releaseTree(host: Host, tree: string, signal: AbortSignal): Promise<void> {
  try {
    await parkTree(host, tree, signal);
  } catch (error) {
    const message = redactForEvidence(error instanceof Error ? error.message : String(error));
    warn(host, `[release] ${tree} was not released: ${message}`);
    throw new Error(message, { cause: error });
  }
}

function staggers(chat: AgentChat): Host["stagger"] {
  const latches = new Map<string, ReturnType<typeof staggerLatch>>();
  return (tag) => {
    const started = async (round: number) => (await listAgents(chat.bin, chat.timeoutMs)).some((row) => row.name.startsWith(`ar-${tag}-r${round}-`));
    const latch = latches.get(tag) ?? staggerLatch(started);
    latches.set(tag, latch);
    return latch;
  };
}

/** The agent-side ports: idea trees, the planner and implementers on the agents account, and the load gate. */
export function arAgentPorts(options: ArAgentsOptions): AgentPorts {
  const allocator = createWorktreeAllocator({ basePath: ".worktrees/autoresearch", budget: 4, allocationGroup: () => "autoresearch", branchPrefix: BRANCH_PREFIX, skipSetup: true });
  const host: Host = { options, chat: options.agentChat, allocator, stagger: staggers(options.agentChat) };
  return {
    allocTree: (input) => allocTree(host, input),
    releaseTree: ({ tree }, signal) => releaseTree(host, tree, signal),
    implement: (input, signal) => implement(host, input, signal),
    plan: (input, signal) => plan(host, input, signal),
    loadWait: loadWaitPort(options.load),
  };
}
