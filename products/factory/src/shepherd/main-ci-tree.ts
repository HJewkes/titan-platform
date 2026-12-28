import { isPassing, withoutSupersededCancels, type CheckRun, type GitHubPort, type RepoSlug } from "@titan-design/github";
import { readMainOnlyContexts } from "../required-checks-policy.js";
import { readBaseRequiredChecks } from "../required-checks.js";
import { judgeMain } from "./main-verdict.js";

interface SameTreeInput {
  repo: RepoSlug;
  mergeSha: string;
  /** The PR head the run's own merge landed; absent for a PR merged elsewhere, which is never read this way. */
  headSha?: string;
  baseRef?: string;
}

interface HeadGreen {
  verdict: "green";
  headSha: string;
  detail: string;
}

/** `statusCheckRuns` stands a context nobody posted in as a queued run with a negative id; on main that is no run at all. */
const isUnposted = (run: CheckRun): boolean => run.id < 0 && run.status === "queued";

/** Whether anything that did run or post at the merge commit failed or is unfinished, which only a read of main may judge. */
async function mainUnsettled(port: GitHubPort, repo: RepoSlug, mergeSha: string): Promise<boolean> {
  const runs = (await port.checkRuns(repo, mergeSha)).filter((run) => run.headSha === mergeSha && !isUnposted(run));
  return withoutSupersededCancels(runs).some((run) => !isPassing(run));
}

/**
 * A repo whose CI posts commit statuses only on PR heads never runs on main (TP-2400 b), so its main CI is the merged
 * head's: when the merge commit records the head's own tree, main holds exactly the code the head's checks passed, as
 * after a fast-forward or a merge of a head already holding its base. Undefined for a repo with no status contexts, a
 * base that requires nothing, a head not green on every required context, or a tree that differs or reads as unknown.
 * Undefined too when the main-only policy is unreadable or names a context, which no head ever ran, or when a run at the
 * merge commit failed or is unfinished: equal trees do not make main's own red green.
 */
export async function headGreenOnSameTree(port: GitHubPort, statusContexts: readonly string[], input: SameTreeInput): Promise<HeadGreen | undefined> {
  const { repo, mergeSha, headSha, baseRef } = input;
  if (statusContexts.length === 0 || headSha === undefined || baseRef === undefined || mergeSha === "") return undefined;
  const [required, mainOnly] = await Promise.all([readBaseRequiredChecks(port, repo, baseRef), readMainOnlyContexts(port, repo, baseRef)]);
  if (!mainOnly.readable || mainOnly.contexts.length > 0) return undefined;
  if (!required.readable || required.checks.contexts.length === 0) return undefined;
  const rules = { contexts: required.checks.contexts, pins: required.checks.pins ?? {} };
  if (judgeMain(headSha, await port.checkRuns(repo, headSha), rules).findings.length > 0) return undefined;
  if (await mainUnsettled(port, repo, mergeSha)) return undefined;
  const [merge, head] = await Promise.all([port.getCommit(repo, mergeSha), port.getCommit(repo, headSha)]);
  if (merge.tree === undefined || merge.tree !== head.tree) return undefined;
  return { verdict: "green", headSha, detail: `merge ${mergeSha} records the tree of PR head ${headSha}, which is green on every required context` };
}
