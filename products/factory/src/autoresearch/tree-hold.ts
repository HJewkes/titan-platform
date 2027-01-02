import { existsSync } from "node:fs";
import type { AgentRow } from "@titan-design/agent-dispatch";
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

/** Proof that the turn never started. Any other error may have left an agent starting, whatever its row says. */
class NotSentError extends Error {}

/** Runs a step that comes before the send, so its failure proves that nothing was sent. */
export async function beforeSend<T>(work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw new NotSentError(error instanceof Error ? error.message : String(error), { cause: error });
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

/** An exited row can predate the turn, or stand for a spawn that never registered, so the transcript must also have grown past the hold. */
export function turnEnded(row: AgentRow | undefined, hold: Hold): boolean {
  if (row?.presence !== "exited") return false;
  const end = transcriptEnd(row);
  return end.offset > (end.path === hold.from.path ? hold.from.offset : 0);
}

async function hasEnded({ chat, warn }: HoldHost, hold: Hold): Promise<boolean> {
  try {
    return turnEnded(await rosterRow(chat, hold.agent), hold);
  } catch (error) {
    warn(`[tree-held] the roster could not be read for ${hold.agent}: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** Returns the checkout to the idea's path and drops the hold, but only once the turn is known to have ended or never begun. */
async function settle(host: HoldHost, hold: Hold, notSent: boolean): Promise<void> {
  if (!notSent && !(await hasEnded(host, hold))) {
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

/** The hold an earlier attempt left, whose turn may still be running; one whose turn `row` shows ended is replaced. */
async function standingHold({ clone }: HoldHost, hold: Hold, row: AgentRow | undefined): Promise<Hold | undefined> {
  const known = await heldTree(clone, hold.tree);
  if (known === undefined) return undefined;
  if (known.hold.agent !== hold.agent) throw new Error(`[tree-held] ${hold.tree} is held for ${known.hold.agent}, not ${hold.agent}`);
  if (!turnEnded(row, known.hold)) return known.hold;
  await execGit(["worktree", "unlock", known.path], clone);
  return undefined;
}

/**
 * Runs `work` with the tree held for `hold.agent`. `row` is the roster row `hold.from` was read from, so an ended turn's
 * transcript never counts for the next one. An error proves nothing about a turn an earlier attempt may have sent.
 */
export async function whileHeld<T>(host: HoldHost, hold: Hold, at: string, work: () => Promise<T>, row?: AgentRow): Promise<T> {
  const standing = await standingHold(host, hold, row);
  if (standing === undefined) await execGit(["worktree", "lock", "--reason", HOLD_PREFIX + JSON.stringify(hold), at], host.clone);
  let notSent = false;
  try {
    return await work();
  } catch (error) {
    notSent = standing === undefined && error instanceof NotSentError;
    throw error;
  } finally {
    await settle(host, standing ?? hold, notSent);
  }
}
