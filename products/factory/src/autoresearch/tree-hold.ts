import { existsSync } from "node:fs";
import { DispatchTimeoutError, type AgentRow } from "@titan-design/agent-dispatch";
import { z } from "zod";
import { rosterRow, transcriptEnd, type AgentChat } from "./agent-run.js";
import { execGit } from "./ratchet.js";

const HOLD_PREFIX = "autoresearch-hold ";
const HoldSchema = z.object({ agent: z.string(), tree: z.string(), from: z.object({ path: z.string().optional(), offset: z.number() }) });

/** The agent sent to work in an idea tree, and where its transcript ended before that turn. */
export type Hold = z.infer<typeof HoldSchema>;
/** A hold and where its checkout sits now, which is not `hold.tree` while a resumed winner has it at its old home. */
export interface HeldTree {
  path: string;
  hold: Hold;
}

interface HoldHost {
  clone: string;
  chat: AgentChat;
  warn: (message: string) => void;
}

/** A spawn or resume that timed out, so the agent may be starting though the roster does not show it. */
class UnansweredSendError extends Error {}

export async function sendTurn(send: () => Promise<unknown>): Promise<void> {
  try {
    await send();
  } catch (error) {
    if (error instanceof DispatchTimeoutError) throw new UnansweredSendError(error.message, { cause: error });
    throw error;
  }
}

function parseHold(reason: string): Hold | undefined {
  return reason.startsWith(HOLD_PREFIX) ? HoldSchema.parse(JSON.parse(reason.slice(HOLD_PREFIX.length))) : undefined;
}

/** The hold is the reason of git's own worktree lock, so it follows the checkout through a move and outlives this process. */
export async function heldTree(clone: string, tree: string): Promise<HeldTree | undefined> {
  const listing = await execGit(["worktree", "list", "--porcelain", "-z"], clone);
  for (const entry of listing.split("\0\0")) {
    const field = (key: string) => entry.split("\0").find((line) => line.startsWith(`${key} `))?.slice(key.length + 1);
    const path = field("worktree");
    const hold = parseHold(field("locked") ?? "");
    if (path !== undefined && hold?.tree === tree) return { path, hold };
  }
  return undefined;
}

/** An exited row can predate a send nobody answered, so there the transcript must also have grown past the hold. */
export function turnEnded(row: AgentRow | undefined, hold: Hold): boolean {
  if (row?.presence !== "exited") return false;
  const end = transcriptEnd(row);
  return end.offset > (end.path === hold.from.path ? hold.from.offset : 0);
}

async function hasLeft({ chat, warn }: HoldHost, hold: Hold, unanswered: boolean): Promise<boolean> {
  try {
    const row = await rosterRow(chat, hold.agent);
    return unanswered ? turnEnded(row, hold) : row === undefined || row.presence === "exited";
  } catch (error) {
    warn(`[tree-held] the roster could not be read for ${hold.agent}: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** Returns the checkout to the idea's path and drops the hold, but only once the agent is known to have exited. */
async function settle(host: HoldHost, hold: Hold, unanswered: boolean): Promise<void> {
  if (!(await hasLeft(host, hold, unanswered))) {
    host.warn(`[tree-held] ${hold.tree} stays held: ${hold.agent} is not confirmed exited`);
    return;
  }
  const held = await heldTree(host.clone, hold.tree);
  if (held === undefined) return;
  if (!existsSync(hold.tree)) await moveHeld(host.clone, held.path, hold.tree);
  await execGit(["worktree", "unlock", hold.tree], host.clone);
}

/** Git moves a locked checkout only when forced twice; the hold is this module's own, so the move keeps it. */
export async function moveHeld(clone: string, from: string, to: string): Promise<void> {
  await execGit(["worktree", "move", "--force", "--force", from, to], clone);
}

/** Runs `work` with the tree held for `hold.agent`. A hold a restarted host left for the same agent is kept as it is. */
export async function whileHeld<T>(host: HoldHost, hold: Hold, at: string, work: () => Promise<T>): Promise<T> {
  const known = await heldTree(host.clone, hold.tree);
  if (known !== undefined && known.hold.agent !== hold.agent) throw new Error(`[tree-held] ${hold.tree} is held for ${known.hold.agent}, not ${hold.agent}`);
  if (known === undefined) await execGit(["worktree", "lock", "--reason", HOLD_PREFIX + JSON.stringify(hold), at], host.clone);
  let unanswered = false;
  try {
    return await work();
  } catch (error) {
    unanswered = error instanceof UnansweredSendError;
    throw error;
  } finally {
    await settle(host, known?.hold ?? hold, unanswered);
  }
}
