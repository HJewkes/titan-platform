/**
 * Withdrawal: a seat takes back its own deposit without anyone answering it. A withdrawn deposit
 * has `<id>.withdrawn` beside it. Nothing here writes an answer file, and an answered deposit is
 * never withdrawn, so withdrawn stays its own status, apart from answered. Every withdraw and
 * restore appends one line to `withdrawals.jsonl` in the spool: who, when, why. Restore writes
 * its line first and only then deletes the marker, so a failed append leaves the deposit
 * withdrawn; the log keeps both lines.
 *
 * `as` is self-declared, as a deposit's asker is: the check stops a seat closing another seat's
 * item by mistake, not a caller who can already write the spool. `actor` names who ran the verb,
 * which differs from the asker when a seat closes items a retired automation filed; marker and log
 * record both, `by` holding the asker as it always has.
 */
import { appendFile, lstat, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { resolveDepositRef } from "./deposit-ref.js";
import { errno } from "./errno.js";
import type { OwnerItem } from "./schema.js";
import { readAnswer, readSpool, withdrawnFileName } from "./spool.js";

export const WITHDRAW_LOG = "withdrawals.jsonl";
/** `superseded:<id>` names the item that replaces this one. */
export const WITHDRAW_REASON = /^(obsolete|resolved|superseded:\S{1,200})$/;

export const withdrawalSchema = z.strictObject({
  reason: z.string().regex(WITHDRAW_REASON),
  /** The deposit's asker. */
  by: z.string().min(1),
  /** Absent only on markers written before the actor was recorded. */
  actor: z.string().min(1).optional(),
  at: z.iso.datetime({ offset: true }),
});
export type Withdrawal = z.infer<typeof withdrawalSchema>;

/** `unknown`: no deposit matches this id. `refused`: a bad reason, or the id is ambiguous, not a deposit, not this asker's, or answered. */
export class WithdrawRefusedError extends Error {
  constructor(
    message: string,
    readonly kind: "unknown" | "refused",
  ) {
    super(message);
    this.name = "WithdrawRefusedError";
  }
}

export interface WithdrawRequest {
  reason: string;
  /** Must equal the deposit's asker. */
  as: string;
  /** Who runs the withdraw; recorded beside the asker. */
  actor: string;
  now?: Date;
}
export interface RestoreRequest {
  as: string;
  actor: string;
  now?: Date;
}
export interface MatchRequest {
  asker: string;
  actor: string;
  /** A deposit matches when it carries any of these keys. */
  keys: readonly string[];
  reason: string;
  now?: Date;
  /** Lists the matches and writes nothing. */
  dryRun?: boolean;
}
export type WithdrawResult = { id: string; outcome: "withdrawn" | "already-withdrawn" };
export type RestoreResult = { id: string; outcome: "restored" | "not-withdrawn" };

const refused = (message: string): WithdrawRefusedError => new WithdrawRefusedError(message, "refused");

/** The withdrawal of item `id`, or undefined when none is filed. Throws on a malformed marker. */
export async function readWithdrawal(dir: string, id: string): Promise<Withdrawal | undefined> {
  let text: string;
  try {
    text = await readFile(join(dir, withdrawnFileName(id)), "utf8");
  } catch (error) {
    if (errno(error) === "ENOENT") return undefined;
    throw error;
  }
  return withdrawalSchema.parse(JSON.parse(text));
}

async function appendLog(dir: string, entry: Record<string, string>): Promise<void> {
  await appendFile(join(dir, WITHDRAW_LOG), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
}

function requireActor(actor: string): void {
  if (actor.trim() === "") throw refused("an actor is required: name the seat running this");
}

/** Only `withdraw` and `restore` are known ops: an unknown one could be a restore under another name. */
const logLineSchema = z.object({ op: z.enum(["withdraw", "restore"]), id: z.string().min(1), at: z.iso.datetime({ offset: true }) });

/**
 * When each restored deposit last came back, by item id, from `withdrawals.jsonl`; empty when no log is there. Throws on
 * a line it cannot read, since that line may be the restore a caller's clock must start from.
 */
export async function readRestores(dir: string): Promise<Map<string, string>> {
  let text: string;
  try {
    text = await readFile(join(dir, WITHDRAW_LOG), "utf8");
  } catch (error) {
    if (errno(error) === "ENOENT") return new Map();
    throw error;
  }
  const latest = new Map<string, string>();
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const { op, id, at } = logLineSchema.parse(JSON.parse(line));
    const known = latest.get(id);
    if (op === "restore" && (known === undefined || Date.parse(at) > Date.parse(known))) latest.set(id, at);
  }
  return latest;
}

/** The deposit `ref` names, by exact id or a hex prefix of at least 8; throws when none or several match. */
async function findDeposit(dir: string, ref: string): Promise<OwnerItem> {
  const found = resolveDepositRef((await readSpool(dir)).items, ref);
  if (found.kind === "not-deposit") throw refused(`${ref} is not a deposit; only a seat's own deposits can be withdrawn`);
  if (found.kind === "ambiguous") throw refused(`ambiguous id ${ref} matches ${found.ids.join(", ")}`);
  if (found.kind === "unknown") throw new WithdrawRefusedError(`unknown id ${ref}; full form is deposit:<32 hex>`, "unknown");
  return found.item;
}

async function ownDeposit(dir: string, ref: string, as: string, actor: string): Promise<OwnerItem> {
  requireActor(actor);
  const item = await findDeposit(dir, ref);
  if (item.asker !== as) throw refused(`${item.id} was filed by ${item.asker ?? "no asker"}, not ${as}`);
  return item;
}

/** False when a marker is already there, so a second withdraw keeps the first reason. */
async function createMarker(dir: string, id: string, withdrawal: Withdrawal): Promise<boolean> {
  try {
    await writeFile(join(dir, withdrawnFileName(id)), `${JSON.stringify(withdrawal)}\n`, { flag: "wx", mode: 0o600 });
    return true;
  } catch (error) {
    if (errno(error) === "EEXIST") return false;
    throw error;
  }
}

/**
 * Withdraws the deposit `ref` names, which `as` filed: its full id, or a hex prefix of at least 8
 * with or without `deposit:`. The result carries the full id. Throws WithdrawRefusedError on an
 * unknown id or a refusal.
 */
export async function withdrawDeposit(dir: string, ref: string, { reason, as, actor, now = new Date() }: WithdrawRequest): Promise<WithdrawResult> {
  if (!WITHDRAW_REASON.test(reason)) throw refused(`reason "${reason}" is not obsolete, resolved or superseded:<id>`);
  const { id } = await ownDeposit(dir, ref, as, actor);
  if ((await readAnswer(dir, id)) !== undefined) throw refused(`${id} is already answered; the owner's answer stands`);
  const withdrawal = { reason, by: as, actor, at: now.toISOString() };
  if (!(await createMarker(dir, id, withdrawal))) return { id, outcome: "already-withdrawn" };
  await appendLog(dir, { op: "withdraw", id, ...withdrawal });
  return { id, outcome: "withdrawn" };
}

/** False when no file is there; any other failure throws. */
async function wasPresent(run: Promise<unknown>): Promise<boolean> {
  try {
    await run;
    return true;
  } catch (error) {
    if (errno(error) === "ENOENT") return false;
    throw error;
  }
}

/** Undoes a withdrawal of the deposit `ref` names, which `as` filed, so it is open again. */
export async function restoreDeposit(dir: string, ref: string, { as, actor, now = new Date() }: RestoreRequest): Promise<RestoreResult> {
  const { id } = await ownDeposit(dir, ref, as, actor);
  const marker = join(dir, withdrawnFileName(id));
  if (!(await wasPresent(lstat(marker)))) return { id, outcome: "not-withdrawn" };
  // Logged before the unlink: a sweep that sees the deposit open must be able to read its restore.
  await appendLog(dir, { op: "restore", id, by: as, actor, at: now.toISOString() });
  if (!(await wasPresent(unlink(marker)))) return { id, outcome: "not-withdrawn" };
  return { id, outcome: "restored" };
}

/** A deposit whose answer or marker cannot be read counts as closed, so a bulk withdraw skips it. */
async function isOpen(dir: string, id: string): Promise<boolean> {
  try {
    if ((await readAnswer(dir, id)) !== undefined) return false;
    await lstat(join(dir, withdrawnFileName(id)));
    return false;
  } catch (error) {
    return errno(error) === "ENOENT";
  }
}

/** Every open deposit `asker` filed with one of `keys`, each withdrawn with `reason` unless `dryRun`. */
export async function withdrawMatching(dir: string, { asker, actor, keys, reason, now = new Date(), dryRun = false }: MatchRequest): Promise<OwnerItem[]> {
  if (!WITHDRAW_REASON.test(reason)) throw refused(`reason "${reason}" is not obsolete, resolved or superseded:<id>`);
  requireActor(actor);
  const { items } = await readSpool(dir);
  const open: OwnerItem[] = [];
  for (const item of items) {
    if (item.asker === asker && item.keys.some((key) => keys.includes(key)) && (await isOpen(dir, item.id))) open.push(item);
  }
  if (!dryRun) for (const item of open) await withdrawDeposit(dir, item.id, { reason, as: asker, actor, now });
  return open;
}
