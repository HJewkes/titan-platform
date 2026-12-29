import type { GitHubPort, RepoSlug } from "@titan-design/github";
import { isObjectLike } from "@titan-design/rpc-protocol/narrow";
import { parseDocument } from "yaml";
import { readMainOnlyContexts } from "../required-checks-policy.js";
import { isWorkflowPath } from "./ci-workflow-yaml.js";

const WORKFLOWS_DIR = ".github/workflows";

/**
 * Events that never start a run at a base-branch commit on their own. Any other event, a push narrowed to other branches
 * included, counts as one that may, so an event missing here only keeps the gate.
 */
const OFF_MAIN_EVENTS: readonly string[] = ["pull_request", "workflow_call", "workflow_dispatch"];

/** How many first-parent commits before the merge must carry no report. */
const HISTORY_SCAN = 10;

interface UnreportedRead {
  port: GitHubPort;
  repo: RepoSlug;
  base: string;
  mergeSha: string;
}

/**
 * Why nothing will ever report on the base branch, else undefined when that is not proven. The proof needs all of: every
 * workflow at the merge and at the base tip starts only from OFF_MAIN_EVENTS, the checks policy names no main-only context,
 * and no check run or status is on the tip, the merge or the commits before it. The history covers what no workflow file
 * shows: an outside CI, or GitHub's own workflows. A read that fails throws, and a missing workflow directory proves
 * nothing, because GitHub also answers 404 for what a token may not see.
 */
export async function unreportedMain(read: UnreportedRead): Promise<string | undefined> {
  const { port, repo, base, mergeSha } = read;
  const tip = await port.getHeadSha(repo, base);
  if (tip === null) return undefined;
  const heads = [...new Set([mergeSha, tip])];
  for (const sha of heads) if (!(await onlyOffMainWorkflows(port, repo, sha))) return undefined;
  const policy = await readMainOnlyContexts(port, repo, base);
  if (!policy.readable || policy.contexts.length > 0) return undefined;
  for (const sha of heads) if (await reported(port, repo, sha)) return undefined;
  const earlier = await silentHistory(port, repo, mergeSha);
  if (earlier === 0) return undefined;
  return `nothing reports on ${base}, so main was not checked: every workflow starts only from ${OFF_MAIN_EVENTS.join(", ")}, and no check run or status is on merge ${mergeSha} or the ${earlier} commits before it`;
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

/** How many first-parent commits before `sha` were read with no report on any; 0 when one has a report or there is none. */
async function silentHistory(port: GitHubPort, repo: RepoSlug, sha: string): Promise<number> {
  let at = sha;
  for (let read = 0; read < HISTORY_SCAN; read += 1) {
    const parent = (await port.getCommit(repo, at)).parents[0];
    if (parent === undefined) return read;
    if (await reported(port, repo, parent)) return 0;
    at = parent;
  }
  return HISTORY_SCAN;
}
