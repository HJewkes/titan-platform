import { dataFence } from "@titan-design/agent-dispatch";
import type { CheckRun, RepoSlug } from "@titan-design/github";
import { DEFAULT_FIX_INITIATIVE } from "./fix-initiative.js";
import type { FailingRead } from "./main-red-logs.js";

interface RedMerge {
  repo: RepoSlug;
  pr: number;
  mergeSha: string;
}

/** Mirrors TP-3987's TEST_ONLY_HINT: `proceedsOnNoRepro` lets only a spec-free test-only PR past a vacuous fix-proof. */
const FLAKE_FIX_REGISTER =
  "If the failure is a flaky test and your fix changes only tests, register the PR with `--kind test-only` and add no `<test>.mutations.json`: with noReproProceed on, its vacuous fix-proof goes on to review, and any mutation spec keeps it NO_REPRO. The red may also thaw on Shepherd's rerun while you work; the task then holds both runs, and its done_when still asks for a root-cause fix, never a retry, a longer timeout or a quarantine.";

/** The priority-1 fix task one red sha files; `fallback` says the merged PR named no initiative. */
export function fixTaskFields(input: RedMerge, read: FailingRead, key: string, fallback: boolean) {
  const { failing, log } = read;
  const short = input.mergeSha.slice(0, 7);
  const jobs = failing.map((run) => run.name).join(", ") || "no failing job read";
  const notes = [
    `Shepherd filed this when main CI went red on ${input.repo} after #${input.pr} merged as ${input.mergeSha}. Merges into the repo are frozen until main is green. Key: ${key}.`,
    ...(fallback ? [`The merged PR's registration named no <initiative>/<id> task, so this was filed into ${DEFAULT_FIX_INITIATIVE}.`] : []),
    ...failing.map((run) => `- ${run.name}: ${run.url}`),
    dataFence("CI log", log),
  ].join("\n\n");
  const title = `main red on ${input.repo} at ${short}: ${jobs}`.slice(0, 200);
  return { title, severity: "high" as const, priority: 1 as const, done_when: `Main CI on ${input.repo} is green at a commit after ${short}.`, tags: ["shepherd", "main-red", key], notes };
}

/** What the spawned fixer is told, with the CI output fenced as data. */
export function fixerBrief(name: string, input: Pick<RedMerge, "repo" | "mergeSha"> & { task: string }, failing: readonly CheckRun[], log: string): string {
  return [
    `You are ${name}, Shepherd's fixer for a red main on ${input.repo}. Main CI went red at merge ${input.mergeSha}, and Shepherd froze merges into the repo. Only a PR registered against the fix task ${input.task} with you as its implementer may merge until main is green.`,
    dataFence("failing jobs", failing.map((run) => run.name).join("\n") || "none read"),
    dataFence("CI log", log),
    `Branch from the latest origin main, fix the failure, and push. Open a PR, then register it with Shepherd (\`titan-factory shepherd register\`) with task \`${input.task}\` and implementer \`${name}\`. Report the PR and end with a line \`Head: <full sha>\` naming the head you pushed.`,
    FLAKE_FIX_REGISTER,
  ].join("\n\n");
}
