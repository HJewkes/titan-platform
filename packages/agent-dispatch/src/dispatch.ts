/**
 * Hands a unit of work to agent-chat's own agent machinery instead of spawning
 * Claude from this package.
 *
 * ## Why this shells out instead of importing
 *
 * agent-chat exposes no library entry that spawns: what it exports builds
 * launch data only, and its launcher passes the whole process env on, which is
 * what `minimalEnv` exists to prevent. The broker serves no spawn route over
 * HTTP either. The supported programmatic surface is the CLI, which forwards a
 * `{t:'spawn'}` frame over the broker's 0600 unix socket.
 *
 * So: `execSafeAsync` against an absolute `agent-chat` path, argv array, minimal
 * env.
 *
 * ## Why the brief is not in argv
 *
 * A brief may carry text the caller did not author, and argv is world-readable
 * via `ps` to any local process. `execFile` with `shell: false` and an argv
 * array already stops that text becoming a token another program parses, so the
 * risk is disclosure, not injection. The brief therefore goes to the child on
 * stdin under `--brief-stdin`: `buildSpawnArgs` returns an argv that carries no
 * brief, and `execSafeAsync`'s `input` carries it instead. The CLI sends it to
 * the broker over the unix socket, and agent-chat gives a HEADLESS agent its
 * brief on stdin rather than in `claude`'s argv.
 *
 * Two things are deliberately NOT claimed here:
 *
 * - Headless is checked, not guaranteed. `assertInstalledHeadless` reads the
 *   installed profile just before the spawn, but the broker re-reads it
 *   afterwards, so a write in between can still give an interactive launch.
 * - The `briefing` slug still travels in argv behind `--briefing`. A caller that
 *   derives it from untrusted text must bound it to a strict slug first.
 *
 * An agent-chat too old to know `--brief-stdin` exits non-zero on the unknown
 * option, which surfaces as a dispatch refusal rather than a silent spawn with a
 * missing brief.
 *
 * ## Privilege note
 *
 * The CLI reaches the broker as the HUMAN, and the broker exempts the human from
 * BOTH its spawn-cwd location policy and its spawn-rate budget. Those two
 * controls do not apply to anything this module starts; the caller must bound
 * spawn volume itself, for example with a single-flight loop.
 *
 * ## What the caller owns
 *
 * Profile names, peer-name derivation and profile installation are caller
 * policy, so the profile allowlist is the caller's `allowedProfiles` argument.
 */

import {
  ExecError,
  ExecTimeoutError,
  execSafeAsync,
  minimalEnv,
  resolveBinaryPath,
  type SafeExecResult,
} from "./exec.js";
import { assertInstalledHeadless } from "./profile-guard.js";
import { timeAgentChatCall } from "./call-timing.js";

/** Each class carries a fixed `name`, so a caller can record which kind of failure it was without its message. */
export class DispatchError extends Error {
  override readonly name: string = "DispatchError";
}

/** The CLI could not connect to the broker, so nothing was asked of it; retrying later is safe. */
export class BrokerUnavailableError extends DispatchError {
  override readonly name: string = "BrokerUnavailableError";
}

/** The CLI did not answer in time, so the spawn or retire may already have happened. */
export class DispatchTimeoutError extends DispatchError {
  override readonly name: string = "DispatchTimeoutError";
}

/** Same shape agent-chat's own registry enforces, checked before we spend a spawn. */
export const PEER_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * Lines agent-chat's CLI prints on stderr when the broker socket is unreachable.
 * Whole-line anchors keep a refusal that merely quotes one of them a refusal.
 */
const BROKER_DOWN_LINES = [
  // BrokerClient.climbLadder, after the reconnect ladder runs out.
  /^could not reach or start the agent-chat broker$/m,
  // brokerRestartingError: the frame never left the client.
  /^broker restarting: .* was NOT sent; retry it within \d+ s\.$/m,
  // A bare connect failure on the socket, for a CLI that surfaces the errno.
  /^(?:Error: )?connect (?:ECONNREFUSED|ENOENT) \S*\.sock$/m,
  // The probe under AGENT_CHAT_NO_AUTOSTART=1, which every call here sets; `agent ls` and the other
  // legacy verbs exit 1 on it, so only their port and ask verbs carry BROKER_UNAVAILABLE_EXIT.
  /^broker unavailable: no broker is listening and AGENT_CHAT_NO_AUTOSTART=1 forbids starting one$/m,
];

/** agent-chat's EX_UNAVAILABLE, which its port verbs, `ask` and `answers` exit with when no broker listens or it predates the verbs. */
export const BROKER_UNAVAILABLE_EXIT = 69;

export function isBrokerUnavailable(result: SafeExecResult): boolean {
  if (result.status === BROKER_UNAVAILABLE_EXIT) return true;
  return (
    result.status !== 0 &&
    BROKER_DOWN_LINES.some((pattern) => pattern.test(result.stderr))
  );
}

/**
 * The CLI's own messages when the broker misses a reply window (BrokerTimeoutError, which may
 * append ": <advice>") or drops after the frame was written (deliveryUnknownError).
 * The frame may have landed, so each is a timeout, not a refusal. stderr only, whole line.
 */
const BROKER_REPLY_TIMEOUT_LINES = [
  /^broker did not answer [a-z_]+_result(?:: .*)?$/m,
  /^broker restarting: the connection to the agent-chat broker was lost before its reply arrived\. Delivery is unknown — .*$/m,
];

export function isBrokerReplyTimeout(result: SafeExecResult): boolean {
  return (
    result.status !== 0 &&
    BROKER_REPLY_TIMEOUT_LINES.some((pattern) => pattern.test(result.stderr))
  );
}

/**
 * Every agent-chat call runs with this; autostart would leave a broker owned by the caller.
 * A non-empty `AGENT_CHAT_HOME` is forwarded so the CLI reaches the broker whose
 * profiles `installedProfilesDir()` just checked, not the default one.
 */
export function agentChatEnv(): Record<string, string> {
  const agentChatHome = process.env.AGENT_CHAT_HOME;
  return {
    ...minimalEnv(),
    AGENT_CHAT_NO_AUTOSTART: "1",
    ...(agentChatHome ? { AGENT_CHAT_HOME: agentChatHome } : {}),
  };
}

/**
 * Who started the agent, recorded on its roster row (CC-1466). A record only: agent-chat's gates read `--spawned-as`,
 * never this, so it widens nothing. Omitted means the argv is exactly what it was before the option existed.
 */
export interface LaunchedBy {
  launchedBy?: "shepherd";
  /** Sent only alongside `launchedBy`. */
  launchReason?: string;
}

/** The roles agent-chat's `--role` accepts. */
export type AgentRole = "implementer" | "reviewer" | "shepherd-review" | "planner" | "other" | `fix-round-${number}`;

/** A task id such as `tp/TP-12`: caller-derived, so it is checked to a strict shape before it reaches argv. */
export const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;

/**
 * What the spawn records on the agent's own row, so later readers (Shepherd's successor walk, the roster) see who the
 * agent works for. Omitted fields leave their flags out of argv.
 */
export interface AgentRecord {
  role?: AgentRole;
  task?: string;
}

function agentRecordArgs({ role, task }: AgentRecord): string[] {
  if (task !== undefined && !TASK_ID_PATTERN.test(task)) throw new DispatchError(`invalid task id: '${task}'`);
  return [...(task === undefined ? [] : ["--task", task]), ...(role === undefined ? [] : ["--role", role])];
}

export function launchedByArgs({ launchedBy, launchReason }: LaunchedBy): string[] {
  if (launchedBy === undefined) return [];
  return ["--launched-by", launchedBy, ...(launchReason === undefined ? [] : ["--launch-reason", launchReason])];
}

export interface DispatchRequest extends LaunchedBy, AgentRecord {
  agentChatBinPath: string;
  /** Derived by the caller, never taken from item content; unique per item, so a re-dispatch collides on purpose. */
  peerName: string;
  /** One of the caller's `allowedProfiles`; never anything an item could name. */
  profile: string;
  brief: string;
  /**
   * active-work slug, handed to agent-chat so ITS briefing auto-load runs.
   * Omitted for the reviewer, whose orientation is the worktree it lands in.
   */
  briefing?: string;
  /** The directory the CLI sends to the broker as the spawn location. */
  cwd: string;
  /** Claude config directory for the agent, such as a second account's; omitted means agent-chat's default. */
  configDir?: string;
  /** Where agent-chat's installed profiles live; omitted means `installedProfilesDir()`. */
  profilesDir?: string;
  /** An existing worktree the agent adopts instead of getting a fresh one; agent-chat then makes no branch and holds no budget slot for it. */
  worktree?: string;
}

export interface DispatchResult {
  peerName: string;
}

/**
 * Built as an array and returned rather than run, so a test can assert the
 * exact argv without starting anything.
 *
 * The brief is deliberately ABSENT from what this returns. It travels on the
 * child's stdin under `--brief-stdin` instead, because argv is
 * world-readable via `ps` and the brief may hold text the caller did not author.
 * That makes "no brief text in argv" a property this function's return value
 * demonstrates on its own, rather than one that depends on how carefully the
 * caller quotes — which is the whole difference between a structural guarantee
 * and a practice.
 */
export function buildSpawnArgs(req: LaunchedBy & AgentRecord & SpawnPlacement & {
  peerName: string;
  profile: string;
  briefing?: string;
  configDir?: string;
  worktree?: string;
}): string[] {
  return [
    "agent",
    "spawn",
    req.peerName,
    req.profile,
    ...(req.briefing === undefined ? [] : ["--briefing", req.briefing]),
    ...(req.configDir === undefined ? [] : ["--config-dir", req.configDir]),
    ...(req.worktree === undefined ? [] : ["--worktree", req.worktree]),
    ...placementArgs(req),
    ...launchedByArgs(req),
    ...agentRecordArgs(req),
    "--brief-stdin",
  ];
}

/** Where and on which account agent-chat runs the agent; each omitted field leaves its flag out of argv. */
export interface SpawnPlacement {
  /** A configured alias or hostname; omitted means the broker's own host. */
  host?: string;
  /** An account name, or `least-used` for the broker's pick. */
  account?: string;
  /** Overrides the profile's surface. */
  surface?: string;
  remoteControl?: boolean;
}

function placementArgs({ host, account, surface, remoteControl }: SpawnPlacement): string[] {
  return [
    ...(host === undefined ? [] : ["--host", host]),
    ...(account === undefined ? [] : ["--account", account]),
    ...(surface === undefined ? [] : ["--surface", surface]),
    ...(remoteControl === true ? ["--remote-control"] : []),
  ];
}

/**
 * Start the agent and return the name it was started under.
 *
 * Fire-and-forget by construction: the CLI exits as soon as the broker has
 * accepted the spawn, so a zero exit means "the agent was started", NOT "the
 * work is done". A caller should record progress, not completion, and close its
 * run from agent-chat's own event stream.
 */
export async function dispatchToAgentChat(
  req: DispatchRequest,
  timeoutMs: number,
  allowedProfiles: readonly string[],
): Promise<DispatchResult> {
  if (!PEER_NAME_PATTERN.test(req.peerName)) {
    throw new DispatchError(`invalid peer name: '${req.peerName}'`);
  }
  // The profile name IS the tool grant, so it is checked against the caller's
  // closed set rather than trusted to be a constant — a profile chosen anywhere further from this line is a
  // different set of Write/Edit/Bash permissions chosen there too.
  if (!allowedProfiles.includes(req.profile)) {
    throw new DispatchError(`unknown profile: '${req.profile}'`);
  }
  assertInstalledHeadless(req.profile, req.profilesDir);
  await runSpawn(req, buildSpawnArgs(req), agentChatEnv(), timeoutMs);
  return { peerName: req.peerName };
}

/**
 * Runs `agent-chat agent spawn` and maps every failure to a `DispatchError`,
 * for each entry that spawns: they differ in argv and env, never in how a
 * refusal reads.
 */
export async function runSpawn(
  req: { agentChatBinPath: string; brief: string; cwd: string },
  args: string[],
  env: Record<string, string>,
  timeoutMs: number,
): Promise<SafeExecResult> {
  // Resolution is INSIDE the try: a missing or non-executable `agent-chat`
  // throws `ExecError` too, and letting that escape would crash the caller's
  // loop with its work still claimed and nothing reported: an orphaned claim,
  // where a refusal must instead be recorded durably.
  let result;
  try {
    const bin = resolveBinaryPath(req.agentChatBinPath, "agent-chat");
    result = await timeAgentChatCall(args, () =>
      execSafeAsync(bin, args, env, timeoutMs, req.brief, req.cwd),
    );
  } catch (err) {
    if (err instanceof ExecTimeoutError) throw new DispatchTimeoutError(err.message);
    if (err instanceof ExecError) throw new DispatchError(err.message);
    throw err;
  }
  if (result.status !== 0) throw spawnRefusal(result);
  return result;
}

function spawnRefusal(result: SafeExecResult): DispatchError {
  // The CLI splits its failures across both streams, so both are read. A
  // BROKER refusal prints on stdout — including the name collision ("the name
  // X is held by a live agent; retire it or choose another"), the expected
  // outcome of re-dispatching work whose previous agent has not retired.
  // A USAGE error goes through `fail()` on stderr, and that is the one an
  // agent-chat too old to know `--brief-stdin` produces; reading only stdout
  // reported it as an unexplained "exited 1".
  //
  // Reported verbatim either way: this package cannot resolve it, and inventing a
  // friendlier message would hide which of the supervisor's several preflight
  // gates actually refused.
  if (isBrokerUnavailable(result)) return brokerUnavailable("agent spawn", result);
  if (isBrokerReplyTimeout(result)) {
    return new DispatchTimeoutError(
      `agent-chat refused the spawn: ${result.stderr.trim()}`,
    );
  }
  const reason = result.stdout.trim() || result.stderr.trim();
  return new DispatchError(
    reason === ""
      ? `agent-chat agent spawn exited ${result.status}`
      : `agent-chat refused the spawn: ${reason}`,
  );
}

export function brokerUnavailable(
  verb: string,
  result: SafeExecResult,
): BrokerUnavailableError {
  return new BrokerUnavailableError(
    `agent-chat ${verb} could not reach the broker: ${result.stderr.trim()}`,
  );
}
