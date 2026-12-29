import { fakeGitHub, fakeSha, githubPort, successRun, type CheckRun, type FakeGitHub, type GitHubPort } from "@titan-design/github";

const HEAD = fakeSha("head");
/** The merge commit of PR 1. */
export const MERGE = fakeSha("merge");
/** A later main commit. */
export const TIP = fakeSha("later-main");
export const HOUR = 60 * 60_000;

/** Changes to main, each applied once the clock reaches its time in ms. */
export type MainEvents = (fake: FakeGitHub) => [number, () => void][];

/** A finished run of the one required check. */
export const settled = (id: number, conclusion: string, at: number): CheckRun => successRun("validate", id, new Date(at).toISOString(), conclusion);
export const running = (id: number): CheckRun => ({ ...settled(id, "success", 0), status: "in_progress", conclusion: null, completedAt: null });

/** PR 1 merged at MERGE, main's tip, with one required check and no main run yet. */
export function mainWorld(): FakeGitHub {
  const fake = fakeGitHub();
  fake.rules = { contexts: ["validate"], strict: false };
  fake.addPr({ headSha: HEAD, baseRef: "main" });
  fake.setRuns(HEAD, [successRun("validate", 1)]);
  fake.refs.set("main", MERGE);
  return fake;
}

/** Main moves to `sha`, a later commit containing every sha in `over`, listed newest first. */
export function pushMain(fake: FakeGitHub, sha: string, over: string[], runs: CheckRun[]): void {
  for (const older of over) fake.compares.set(`${older}...${sha}`, { mergeBaseSha: older, files: [] });
  fake.history = [sha, ...over].map((commit) => ({ sha: commit, message: commit, committedAt: "2026-10-25T10:00:00Z" }));
  fake.setRuns(sha, runs);
  fake.refs.set("main", sha);
}

/** `port` with `events` applied to the fake once the clock reaches each one's time. */
export function scheduled(fake: FakeGitHub, clock: () => number, events: ReturnType<MainEvents>): GitHubPort {
  const due = [...events];
  const apply = () => {
    while (due[0] !== undefined && clock() >= due[0][0]) due.shift()![1]();
  };
  const port = githubPort(fake.wire);
  return { ...port, checkRuns: async (repo, sha) => (apply(), port.checkRuns(repo, sha)), getHeadSha: async (repo, ref) => (apply(), port.getHeadSha(repo, ref)) };
}
