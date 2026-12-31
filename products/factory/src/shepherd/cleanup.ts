import type { GitHubPort, PullRequest, RepoSlug } from "@titan-design/github";
import { OVERLAY_SHAPES } from "@titan-design/review-panel";
import { z } from "zod";
import { redactCredentials } from "../redact.js";
import { deadline, type Deadline } from "../workflows/deadline.js";
import { consoleTextOf, errorClass, failureOf } from "./error-class.js";
import { ALL_SLICES_LANDED, completedBefore, heldOpenBy, LANDED_BEFORE_THIS_PR, SLICE_TAGS, sliceProgress } from "./held-open.js";
import type { Registration, ShepherdStoreRef } from "./store.js";
import { carriesUnlanded, closesTask, otherOpenOnTask } from "./task-close.js";
import type { CleanupAgent, CleanupAgents, CleanupPorts, CleanupTasks, TaskClose } from "./ports.js";


/** The CC-188 grace clock: a retire waits this long past the agent's exit, so its last writes settle. */
const SH_CLEANUP_GRACE_MS = 3 * 60_000;
export const SH_CLEANUP_RETRY_MS = 10 * 60_000;
export const SH_CLEANUP_GIVE_UP_MS = 60 * 60_000;
const SH_CLEANUP_POLL_MS = 30_000;

interface CleanupDeps {
  port: GitHubPort;
  store: ShepherdStoreRef;
  now: () => number;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  pollMs?: number;
  cleanup?: CleanupPorts;
  /** An advisory repo's head ref is never deleted, even after a human merge. */
  advisory?: (repo: RepoSlug) => boolean;
  /** Absent means `keep`: every merge of an unsliced PR closes its task. */
  taskClose?: TaskClose;
}

/** What the run's own merge step knew of the PR it merged; with it, cleanup reads no PR. */
export interface MergedPr {
  baseRef: string;
  headRef: string;
  headRepo: RepoSlug | null;
  headSha: string;
  mergeSha: string;
}

export interface CleanupInput {
  repo: RepoSlug;
  pr: number;
  runId: string;
  /** Absent for a PR merged outside the run, or a step recorded before the field: each part then reads the PR. */
  merged?: MergedPr;
}

type PrAfterMerge = Pick<PullRequest, "merged" | "baseRef" | "headRef" | "headRepo" | "headSha" | "mergeSha">;

async function prAfterMerge(port: GitHubPort, input: CleanupInput): Promise<PrAfterMerge> {
  return input.merged === undefined ? port.getPr(input.repo, input.pr) : { merged: true, ...input.merged };
}

const Retargeted = z.object({ pr: z.number(), ok: z.boolean(), error: z.string().optional() });
type Retargeted = z.infer<typeof Retargeted>;

export const CleanupResult = z.looseObject({
  ref: z.string(),
  /** The open PRs based on the merged head branch that cleanup moved onto its base before the delete; absent in a step recorded before the field. */
  retargeted: z.array(Retargeted).optional(),
  task: z.string(),
  retired: z.array(z.string()),
  caveats: z.array(z.string()),
});

type Cleanup = z.infer<typeof CleanupResult>;

/** What the head-ref part did, kept across its retries: a retarget is recorded once per child, the last attempt winning. */
interface Done {
  caveats: string[];
  retargeted: Map<number, Retargeted>;
}

interface Waiter {
  clock: Deadline;
  pollMs: number;
  signal: AbortSignal;
  now: () => number;
  caveats: string[];
}

/** Safe to repeat: every part reads before it writes, and refusals end as caveats after an hour, never as a failed run. Each part has its own hour. */
export async function runCleanup(deps: CleanupDeps, input: CleanupInput, signal: AbortSignal): Promise<Cleanup> {
  const caveats: string[] = [];
  const waiter = (): Waiter => ({ clock: deadline({ now: deps.now, sleep: deps.sleep, timeoutMs: SH_CLEANUP_GIVE_UP_MS }), pollMs: deps.pollMs ?? SH_CLEANUP_POLL_MS, signal, now: deps.now, caveats });
  const done: Done = { caveats, retargeted: new Map() };
  const ref = (await retrying(`head ref of #${input.pr}`, () => deleteHead(deps, input, done), waiter())) ?? "unread";
  const retargeted = [...done.retargeted.values()];
  await retrying(`hold on #${input.pr}`, () => releaseLanded(deps, input), waiter());
  const registration = deps.store.get().byRun(input.runId);
  if (registration === undefined || deps.cleanup === undefined) {
    const why = registration === undefined ? "no registration" : "no cleanup ports wired";
    return { ref, retargeted, task: why, retired: [], caveats };
  }
  const task = await settleTask(deps, registration, input, waiter());
  const retired = await retireAll(deps.cleanup.agents, deps.store.get(), registration, input, waiter());
  return { ref, retargeted, task, retired, caveats };
}

/**
 * The ref lives in the head repo, so a fork's same-named branch in the base repo is never touched; the port skips forks
 * and the default branch. A merged branch can be re-created for new work, and deleting it closes the PR that now heads
 * it, so it is kept. An API delete also closes every open PR based on the branch, and only GitHub's own delete-on-merge
 * retargets them first, so each is retargeted onto the merged PR's base here.
 */
async function deleteHead(deps: CleanupDeps, input: CleanupInput, done: Done): Promise<string> {
  const { port } = deps;
  if (deps.advisory?.(input.repo)) return "advisory";
  const pr = await prAfterMerge(port, input);
  if (!pr.merged) return "not-merged";
  if (pr.headRepo?.toLowerCase() === input.repo.toLowerCase() && pr.headRef !== (await port.defaultBranch(input.repo))) {
    const kept = await keptFor(port, input, pr, done);
    if (kept !== undefined) return kept;
  }
  const result = await port.deleteRef(input.repo, { branch: pr.headRef, repo: pr.headRepo });
  return result.done ? "deleted" : result.skipped;
}

/**
 * Why an in-repo head branch stays, or undefined when no open PR heads it or is based on it. The first list picks the
 * children to retarget, none when the branch is in use again; a fresh list, read just before the delete, decides.
 */
async function keptFor(port: GitHubPort, input: CleanupInput, { headRef, baseRef }: PrAfterMerge, done: Done): Promise<"head-open" | "children-open" | undefined> {
  const first = await port.listOpenPrs(input.repo);
  if (headedBy(first, input, headRef).length === 0) {
    for (const child of basedOn(first, headRef)) done.retargeted.set(child, await retarget(port, input.repo, child, baseRef));
  }
  const fresh = await port.listOpenPrs(input.repo);
  const heads = headedBy(fresh, input, headRef);
  if (heads.length > 0) {
    done.caveats.push(`head ref of #${input.pr} kept: it heads open ${numbered(heads)}`);
    return "head-open";
  }
  const based = basedOn(fresh, headRef);
  if (based.length === 0) return undefined;
  done.caveats.push(`head ref of #${input.pr} kept: open ${numbered(based)} still based on it`);
  return "children-open";
}

type OpenPrs = Awaited<ReturnType<GitHubPort["listOpenPrs"]>>;

const basedOn = (open: OpenPrs, branch: string): number[] => open.filter((pr) => pr.baseRef === branch).map((pr) => pr.number);

/** A fork's same-named branch is another ref, and a lagging list can still show the merged PR as open. */
const headedBy = (open: OpenPrs, { repo, pr: merged }: CleanupInput, branch: string): number[] =>
  open.filter((pr) => pr.number !== merged && pr.headRef === branch && pr.headRepo?.toLowerCase() === repo.toLowerCase()).map((pr) => pr.number);

const numbered = (prs: number[]): string => prs.map((pr) => `#${pr}`).join(", ");

/** A failed retarget is recorded, never thrown, so the re-list keeps the branch; the error is stored as its class and a scrubbed, bounded message, since the output can reach a public PR. */
async function retarget(port: GitHubPort, repo: RepoSlug, pr: number, base: string): Promise<Retargeted> {
  return port.setPrBase(repo, pr, base).then(
    (write) => (write.done || write.skipped === "unchanged" ? { pr, ok: true } : { pr, ok: false, error: write.skipped }),
    (error: unknown) => ({ pr, ok: false, error: scrubbedError(error) }),
  );
}

const MAX_ERROR_CHARS = 200;

/** URLs go whole, since a query can carry a credential no pattern names; the class stays first so a cut message still says what threw. */
function scrubbedError(error: unknown): string {
  const text = redactCredentials(consoleTextOf(error).replace(/\b[a-z][a-z0-9+.-]*:\/\/\S*/gi, "[url]")).replace(/\s+/g, " ").trim();
  return `${errorClass(error)}: ${text}`.slice(0, MAX_ERROR_CHARS);
}

const CLEANUP_ACTOR = "shepherd:cleanup";

/** No Shepherd merge passes an owner-asked hold, so a PR that merged with one in force merged around it; its release event says so. */
const OWNER_HOLD_BYPASSED = "owner hold bypassed: merged outside Shepherd";

/** A hold, satisfied or not, has nothing left to hold once the PR merged; an open PR keeps it. The release event keeps who satisfied it, since the release clears that from the row. */
async function releaseLanded(deps: CleanupDeps, input: CleanupInput): Promise<void> {
  const store = deps.store.get();
  const registration = store.byRun(input.runId);
  if (registration?.held !== true) return;
  const pr = await prAfterMerge(deps.port, input);
  if (!pr.merged) return;
  const by = { actor: CLEANUP_ACTOR, headSha: pr.headSha };
  if (registration.ownerHold) store.releaseOwnerHold(input.runId, by, `${OWNER_HOLD_BYPASSED} (${registration.ownerHold.reason})`);
  if (store.byRun(input.runId)?.held) store.release(input.runId, by, satisfiedReason(store.byRun(input.runId)));
}

function satisfiedReason(registration: Registration | undefined): string | undefined {
  const holdSatisfied = registration?.holdSatisfied;
  if (!holdSatisfied) return undefined;
  const { head, by } = holdSatisfied;
  return `merged on ${by.reviewer}'s MERGE at ${head} (${by.agentId}/${by.sessionId})`;
}

/**
 * A slice PR notes its task and leaves it open, because the task's other slices have not landed. Any other PR cites itself
 * and its merge sha in the task's notes, then closes it, unless the task is sliced or an epic (CC-1150 closed on one
 * unregistered slice). A note with an unread merge sha is never written, so a retry cannot add a second line for the
 * landing; a close still goes ahead then, citing the PR alone, because an unreadable GitHub must not keep a merged task open.
 */
async function settleTask(deps: CleanupDeps, registration: Registration, input: CleanupInput, wait: Waiter): Promise<string> {
  const tasks = deps.cleanup!.tasks;
  const pr = await retrying(`merge sha of #${input.pr}`, () => prAfterMerge(deps.port, input), wait);
  const landing = `${input.repo}#${input.pr} at ${pr?.mergeSha ?? "unknown"}`;
  if (deps.taskClose === "last-slice-only") return pr === undefined ? "unread" : settleLastSliceOnly(deps, registration, input, landing, wait);
  if (registration.slice === null) return onOpenTask(registration.task, wait, closeUnlessSliced(tasks, landing, pr !== undefined, registration.lastSlice, carriedBy(deps, registration, input)), tasks);
  if (pr === undefined) return "unread";
  return onOpenTask(registration.task, wait, noteThenCloseIfLast(tasks, registration.slice, landing, registration.lastSlice), tasks);
}

/** Noting the slice first lets the close read it: the slice that completes the list closes the task, any other leaves it open and names what holds it. */
function noteThenCloseIfLast(tasks: CleanupTasks, slice: string, landing: string, lastSlice = false): (initiative: string, id: string) => Promise<string> {
  return async (initiative, id) => {
    await noteSlice(tasks, slice, landing)(initiative, id);
    const slicing = await tasks.slicing(initiative, id);
    const heldBy = !lastSlice && completedBefore(slicing, landingLine(slice, landing)) ? LANDED_BEFORE_THIS_PR : heldOpenBy(slicing, lastSlice);
    if (heldBy !== ALL_SLICES_LANDED && !(lastSlice && heldBy === undefined)) {
      if (heldBy !== undefined) await tasks.appendNote(initiative, id, `${slice} merged; task left open: ${heldBy}`);
      return "noted";
    }
    await tasks.appendNote(initiative, id, `closed by Shepherd: ${landing} merged`);
    await tasks.done(initiative, id);
    return "done";
  };
}

const landingLine = (slice: string, landing: string): string => `${slice} landed in ${landing}`;

const noteSlice = (tasks: CleanupTasks, slice: string, landing: string) => (initiative: string, id: string) => tasks.appendNote(initiative, id, landingLine(slice, landing)).then(() => "noted");

/**
 * Unlike `keep`, a PR body or open-PR list that cannot be read leaves the task open, since a wrong close is what this mode
 * guards against. A slice registration still notes its slice landed, before a last-slice close reads the plan's slices.
 */
async function settleLastSliceOnly(deps: CleanupDeps, registration: Registration, input: CleanupInput, landing: string, wait: Waiter): Promise<string> {
  const tasks = deps.cleanup!.tasks;
  const read = async () => closesTask(registration, (await deps.port.getPr(input.repo, input.pr)).body, await otherOpenOnTask(deps.port, deps.store.get().all(), registration));
  const closes = await retrying(`last slice of #${input.pr}`, read, wait);
  if (closes === undefined) return "unread";
  if (registration.slice !== null) await onOpenTask(registration.task, wait, noteSlice(tasks, registration.slice, landing), tasks);
  if (closes) return onOpenTask(registration.task, wait, closeUnlessSliced(tasks, landing, true, registration.lastSlice, carriedBy(deps, registration, input)), tasks);
  if (registration.slice !== null) return "noted";
  return onOpenTask(registration.task, wait, (initiative, id) => tasks.appendNote(initiative, id, `slice merged: ${landing}`).then(() => "slice-noted"), tasks);
}

type CarriedBy = (progress: { planned: number; unlanded: string[] }) => Promise<string[]>;

/** A PR registered with no slice may still be the one that lands every slice left on its task (TP-4776); only a positive declaration in the body carries (see `carriesUnlanded`), and a body or PR list that cannot be read keeps the task open. */
const carriedBy = (deps: CleanupDeps, registration: Registration, input: CleanupInput): CarriedBy => async (progress) => {
  if (registration.slice !== null || progress.unlanded.length === 0) return [];
  const body = (await deps.port.getPr(input.repo, input.pr)).body;
  const otherOpen = await otherOpenOnTask(deps.port, deps.store.get().all(), registration);
  return carriesUnlanded(progress, body, otherOpen) ? progress.unlanded : [];
};

/** The note goes first: a crash between the two leaves an open task with its citation, and the replay finds the line already there. */
function closeUnlessSliced(tasks: CleanupTasks, landing: string, shaRead: boolean, lastSlice: boolean | undefined, carriedBy: CarriedBy): (initiative: string, id: string) => Promise<string> {
  return async (initiative, id) => {
    const slicing = await tasks.slicing(initiative, id);
    const carried = await carriedBy(sliceProgress(slicing, lastSlice));
    const heldBy = heldOpenBy(slicing, lastSlice, carried);
    if (heldBy === undefined || ((lastSlice || carried.length > 0) && heldBy === ALL_SLICES_LANDED)) {
      const overrodeTag = lastSlice && SLICE_TAGS.some((tag) => slicing.tags.includes(tag));
      await tasks.appendNote(initiative, id, `closed by Shepherd: ${overrodeTag ? "last slice " : ""}${landing} merged`);
      await tasks.done(initiative, id);
      return "done";
    }
    if (!shaRead) return "unread";
    await tasks.appendNote(initiative, id, `PR ${landing} merged; task left open: ${heldBy}`);
    return "left-open";
  };
}

async function onOpenTask(key: string, wait: Waiter, act: (initiative: string, id: string) => Promise<string>, tasks: CleanupTasks): Promise<string> {
  const slash = key.indexOf("/");
  if (slash <= 0 || slash === key.length - 1) {
    wait.caveats.push(`task ${key} is not <initiative>/<id>`);
    return "unparsed";
  }
  const [initiative, id] = [key.slice(0, slash), key.slice(slash + 1)];
  const close = async (): Promise<string> => {
    const state = await tasks.state(initiative, id);
    if (state !== "open") return state === "done" ? "already-done" : "missing";
    return act(initiative, id);
  };
  return (await retrying(`task ${key} not closed`, close, wait)) ?? "unread";
}

async function retrying<T>(what: string, attempt: () => Promise<T>, wait: Waiter): Promise<T | undefined> {
  for (;;) {
    try {
      return await attempt();
    } catch (error) {
      if (wait.clock.expired()) {
        wait.caveats.push(`${what}: ${failureOf(error)}`);
        return undefined;
      }
      await wait.clock.sleep(wait.pollMs, wait.signal);
    }
  }
}


/** Newest successor first, then the implementer, then this PR's fresh reviewers and their panel members; the standing reviewer is never among them. */
function retireOrder(registration: Registration, lineageSuccessors: readonly string[], roster: readonly CleanupAgent[], input: CleanupInput): string[] {
  const successorName = new RegExp(`^${escapeRegExp(registration.implementer)}-s(\\d+)$`);
  const numbered = roster.flatMap((agent) => {
    const k = successorName.exec(agent.name)?.[1];
    return k === undefined ? [] : [{ name: agent.name, k: Number(k) }];
  });
  const successors = [...[...lineageSuccessors].reverse(), ...numbered.sort((a, b) => b.k - a.k).map((agent) => agent.name)];
  const reviewers = roster.map((agent) => agent.name).filter(isOwnReviewer(input.repo, input.pr));
  const standing = registration.policy.reviewer;
  return [...new Set([...successors, registration.implementer, ...reviewers])].filter((name) => name !== standing);
}

const MEMBER_SUFFIX = `(?:-(?:${OVERLAY_SHAPES.join("|")})(?:-\\d+)?)?`;

/**
 * Shepherd's own reviewers of one PR: its fresh reviewers, and the panel members named after one of them or after the PR's
 * base. Park and cleanup both find them by this one test, so a new name form cannot reach only one of them.
 */
export function isOwnReviewer(repo: RepoSlug, pr: number): (name: string) => boolean {
  const own = new RegExp(`^${escapeRegExp(freshReviewerBase(repo, pr))}(?:-\\d+)?${MEMBER_SUFFIX}$`);
  return (name) => own.test(name);
}

/** The name `sh-review` gives the first fresh reviewer of a PR; later ones append `-<k>`. */
export function freshReviewerBase(repo: RepoSlug, pr: number): string {
  const slug = (part: string | undefined): string => (part ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
  const [owner, name] = repo.split("/");
  return `rv-${slug(owner) || "owner"}-${slug(name) || "repo"}-${pr}`;
}

async function retireAll(agents: CleanupAgents, store: ReturnType<ShepherdStoreRef["get"]>, registration: Registration, input: CleanupInput, wait: Waiter): Promise<string[]> {
  const lineage = store.authorsOf(registration.runId).filter((author) => author.role === "successor").map((author) => author.name);
  const roster = (await retrying("agent roster", () => agents.roster(), wait)) ?? [];
  const retired: string[] = [];
  for (const name of retireOrder(registration, lineage, roster, input)) {
    const caveat = await retireWhenSettled(agents, name, wait);
    if (caveat === undefined) retired.push(name);
    else wait.caveats.push(caveat);
  }
  return retired;
}

/** Exit time is when this step first saw the agent exited, which is never earlier than the real exit, so the grace holds. */
async function retireWhenSettled(agents: CleanupAgents, name: string, wait: Waiter): Promise<string | undefined> {
  let exitedAt: number | undefined;
  let nextTry = 0;
  let last = "not seen exited";
  for (;;) {
    const row = await rosterRow(agents, name).catch((error: unknown) => (last = failureOf(error), "unread" as const));
    if (row === undefined || (row !== "unread" && row.status === "retired")) return undefined;
    if (row !== "unread") exitedAt = row.presence === "exited" ? (exitedAt ?? wait.now()) : undefined;
    if (exitedAt !== undefined && wait.now() >= Math.max(exitedAt + SH_CLEANUP_GRACE_MS, nextTry)) {
      const held = await heldByFreshRoster(agents, name);
      if (held !== undefined) {
        last = held;
        exitedAt = undefined;
        continue;
      }
      const refused = await agents.retire(name).then(() => undefined, (error: unknown) => error);
      if (refused === undefined || alreadyGone(refused)) return undefined;
      last = retireRefusal(refused);
      nextTry = wait.now() + SH_CLEANUP_RETRY_MS;
    }
    if (wait.clock.expired()) return `retire ${name}: ${last}`;
    await wait.clock.sleep(wait.pollMs, wait.signal);
  }
}

/** The cached roster may predate a resume, so the final decision reads the broker afresh. Returns why the retire must wait; an unreadable roster blocks it too. */
async function heldByFreshRoster(agents: CleanupAgents, name: string): Promise<string | undefined> {
  agents.invalidate();
  let unreadable = "";
  const row = await rosterRow(agents, name).catch((error: unknown) => ((unreadable = `roster unreadable before retire: ${failureOf(error)}`), "unread" as const));
  if (row === "unread") return unreadable;
  return row !== undefined && row.presence !== "exited" && row.status !== "retired" ? "resumed before retire" : undefined;
}

async function rosterRow(agents: CleanupAgents, name: string): Promise<CleanupAgent | undefined> {
  return (await agents.roster()).find((agent) => agent.name === name);
}

/** Reads the refusal text only to recognise an agent that is already gone; none of it is stored. */
const alreadyGone = (error: unknown): boolean => /no agent named|already retired/i.test(consoleTextOf(error));

/** Fixed words for the refusals an owner triages by, since the refusal's own text names paths. */
const KNOWN_REFUSALS: readonly (readonly [RegExp, string])[] = [
  [/unpushed/i, "the worktree has unpushed commits"],
  [/uncommitted|untracked/i, "the worktree has uncommitted changes"],
];

function retireRefusal(error: unknown): string {
  const text = consoleTextOf(error);
  return KNOWN_REFUSALS.find(([pattern]) => pattern.test(text))?.[1] ?? failureOf(error);
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
