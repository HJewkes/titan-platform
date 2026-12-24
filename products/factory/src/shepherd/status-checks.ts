import { statusCheckRuns, type GitHubPort, type RepoSlug, type RequiredChecks } from "@titan-design/github";

/** The commit-status contexts a repo's CI posts instead of Actions runs; empty for every repo that has none configured. */
type StatusContexts = (repo: RepoSlug) => readonly string[];

/** Reads `shepherd.repos.<repo>.statusContexts` afresh on each call; keys match in any case, and every matching key counts. */
export function configuredStatusContexts(read: () => Readonly<Record<string, { statusContexts?: readonly string[] }>> | undefined): StatusContexts {
  return (repo) => {
    const entries = Object.entries(read() ?? {}).filter(([key]) => key.toLowerCase() === repo.toLowerCase());
    return [...new Set(entries.flatMap(([, config]) => config.statusContexts ?? []))];
  };
}

/** Where a fallback to configured contexts is recorded, so a run's timeline shows the required contexts came from config. */
type FallbackNote = (line: string) => void;

const warnFallback: FallbackNote = (line) => console.warn(`shepherd: ${line}`);

/**
 * Every check-run read of a repo with status contexts also carries each context as a check run, so land's ci-wait, its
 * open-repo rule and main CI judge it with the same judges as Actions runs. A repo with none reads exactly as before. A
 * failed status read fails the check-run read, so a red status that could not be read never reads as green.
 */
export function withStatusChecks(port: GitHubPort, contextsFor: StatusContexts, note: FallbackNote = warnFallback): GitHubPort {
  return {
    ...port,
    requiredChecks: (repo, branch) => requiredOrConfigured(port, contextsFor, note, repo, branch),
    checkRuns: async (repo, sha) => {
      const contexts = contextsFor(repo);
      if (contexts.length === 0) return port.checkRuns(repo, sha);
      const [runs, statuses] = await Promise.all([port.checkRuns(repo, sha), port.commitStatuses(repo, sha)]);
      return [...runs, ...statusCheckRuns(statuses, sha, contexts)];
    },
  };
}

/**
 * A private repo on GitHub's free plan cannot read its rules at all, so its configured status contexts stand in as the
 * required ones. The wire answers that refusal as no rules marked `planRefused` (rules-read.ts), so only that mark falls
 * back; a read that found rules or none, and any error, pass through, and a repo with no contexts configured still fails closed.
 * Residual risk, owner-accepted 2026-12-03 for free-plan private repos (TP-6922): a commit status names no trusted poster,
 * so any holder of the shared token can post a configured context green; a reviewer MERGE at the head is still required.
 * Pinning the poster is TP-6923.
 */
async function requiredOrConfigured(port: GitHubPort, contextsFor: StatusContexts, note: FallbackNote, repo: RepoSlug, branch: string): Promise<RequiredChecks> {
  const checks = await port.requiredChecks(repo, branch);
  const contexts = contextsFor(repo);
  if (checks.planRefused !== true || contexts.length === 0) return checks;
  note(`required contexts of ${repo}@${branch} from config (rules unreadable: GitHub's free plan refused the read): ${contexts.join(", ")}`);
  return { contexts: [...contexts], strict: false };
}
