import type { GitHubPort, RepoSlug } from "@titan-design/github";
import { isObjectLike } from "@titan-design/rpc-protocol/narrow";
import { parseDocument } from "yaml";
import { readMainOnlyContexts } from "../required-checks-policy.js";
import { isWorkflowPath } from "./ci-workflow-yaml.js";

const WORKFLOWS_DIR = ".github/workflows";

/**
 * Events that never start a run at a base-branch commit on their own. Any other event, a push narrowed to other branches
 * included, counts as one that may, so an event missing here only keeps the watch on main.
 */
const OFF_MAIN_EVENTS: readonly string[] = ["pull_request", "workflow_call", "workflow_dispatch"];

/** How many base-branch tips before the merge must carry no report, unless the branch is younger than that. */
const EARLIER_TIPS = 10;

/** What GitHub gives as the commit before a branch was created. */
const NO_COMMIT = "0".repeat(40);

type RefMoves = Awaited<ReturnType<GitHubPort["refActivity"]>>;

interface UnreportedRead {
  port: GitHubPort;
  repo: RepoSlug;
  base: string;
  mergeSha: string;
  /** The commit whose runs the judge follows: the merge, or a newer push. */
  watchedSha: string;
}

/**
 * Why nothing will ever report on the base branch, else undefined when that is not proven. The proof needs all of: every
 * workflow at the merge and at each tip since starts only from OFF_MAIN_EVENTS, the checks policy names no main-only
 * context, and no check run or status is on any of those tips, the watched commit or the tips before the merge. The earlier
 * tips cover what no workflow file shows: an outside CI, or GitHub's own workflows. A read that fails throws, and a missing
 * workflow directory proves nothing, because GitHub also answers 404 for what a token may not see.
 */
export async function unreportedMain(read: UnreportedRead): Promise<string | undefined> {
  const { port, repo, base, mergeSha, watchedSha } = read;
  const tips = tipsAround(await port.refActivity(repo, base), mergeSha, await port.getHeadSha(repo, base));
  if (tips === undefined) return undefined;
  const sinceMerge = [...new Set([mergeSha, watchedSha, ...tips.later])];
  for (const sha of new Set([...sinceMerge, ...tips.earlier])) if (await reported(port, repo, sha)) return undefined;
  const policy = await readMainOnlyContexts(port, repo, base);
  if (!policy.readable || policy.contexts.length > 0) return undefined;
  for (const sha of sinceMerge) if (!(await onlyOffMainWorkflows(port, repo, sha))) return undefined;
  return `nothing reports on ${base}, so main was not checked: every workflow starts only from ${OFF_MAIN_EVENTS.join(", ")}, and no check run or status is on merge ${mergeSha}, any tip of ${base} since, or the ${tips.earlier.length} before it`;
}

/**
 * The branch's tips after the merge and before it, from its moves, newest first. Commits' parents would not do: a rebase
 * merge puts the PR's own commits there, which were never tips, so an outside CI never saw them. Undefined unless the moves
 * run unbroken from the current tip back past the merge to EARLIER_TIPS tips or the branch's creation.
 */
function tipsAround(moves: Readonly<RefMoves>, mergeSha: string, tip: string | null): { later: string[]; earlier: string[] } | undefined {
  const merged = moves.map((move) => move.after).lastIndexOf(mergeSha);
  if (merged === -1 || moves[0]?.after !== tip) return undefined;
  const read = moves.slice(0, merged + EARLIER_TIPS);
  if (read.some((move, at) => at > 0 && move.after !== read[at - 1]?.before)) return undefined;
  const earlier = read.slice(merged).map((move) => move.before);
  const fromCreation = read.length === moves.length && earlier.at(-1) === NO_COMMIT;
  if (fromCreation) earlier.pop();
  else if (earlier.length < EARLIER_TIPS) return undefined;
  const later = read.slice(0, merged).map((move) => move.after);
  return earlier.length === 0 || [...later, ...earlier].includes(NO_COMMIT) ? undefined : { later, earlier };
}

async function onlyOffMainWorkflows(port: GitHubPort, repo: RepoSlug, sha: string): Promise<boolean> {
  const paths = ((await port.listFiles(repo, WORKFLOWS_DIR, sha)) ?? []).map((file) => file.path).filter(isWorkflowPath);
  if (paths.length === 0) return false;
  const files = await Promise.all(paths.map((path) => port.getFile(repo, path, sha)));
  return files.every((file) => file !== null && startsOnlyOffMain(file.content));
}

function startsOnlyOffMain(content: string): boolean {
  const events = eventsOf(content);
  return events.length > 0 && events.every((event) => OFF_MAIN_EVENTS.includes(event));
}

/** The events under `on`, in its string, list or map form; empty for a file that does not parse or names none. */
function eventsOf(content: string): string[] {
  const doc = parseDocument(content, { uniqueKeys: true });
  if (doc.errors.length > 0) return [];
  const tree: unknown = doc.toJS();
  const on = isObjectLike(tree) ? tree.on : undefined;
  if (Array.isArray(on)) return on.map(String);
  if (isObjectLike(on)) return Object.keys(on);
  return typeof on === "string" ? [on] : [];
}

/** A configured context nobody posted reads as a queued run with a negative id (`statusCheckRuns`), which is no report. */
async function reported(port: GitHubPort, repo: RepoSlug, sha: string): Promise<boolean> {
  const [runs, statuses] = await Promise.all([port.checkRuns(repo, sha), port.commitStatuses(repo, sha)]);
  return statuses.length > 0 || runs.some((run) => run.id > 0);
}
