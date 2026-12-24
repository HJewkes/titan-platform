import { describe, expect, it } from "vitest";
import { GhError, type GhExec, type GhResult } from "./exec.js";
import { ghCliWire } from "./gh-cli.js";
import { fakeGitHub, fakeSha } from "./fake.js";
import { githubPort } from "./port.js";

const H1 = fakeSha("head1");

interface Call {
  args: readonly string[];
  input?: string;
}

/** Answers each `gh` call by the first matching path fragment; records every argv. */
function scriptedGh(answers: Record<string, GhResult | string>): { exec: GhExec; calls: Call[] } {
  const calls: Call[] = [];
  const exec: GhExec = async (args, input) => {
    calls.push({ args, input });
    const key = Object.keys(answers).find((fragment) => args.join(" ").includes(fragment));
    const answer = key === undefined ? "{}" : answers[key]!;
    return typeof answer === "string" ? { code: 0, stdout: answer, stderr: "" } : answer;
  };
  return { exec, calls };
}

const REPO = "octo/demo";

/** What `gh api -i` prints: the status line, headers, a blank line, then the body. */
function included(status: number, headers: Record<string, string>, body: unknown): GhResult {
  const head = [`HTTP/2.0 ${status} X`, ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`)].join("\r\n");
  return { code: status < 300 ? 0 : 1, stdout: `${head}\r\n\r\n${body === undefined ? "" : JSON.stringify(body)}`, stderr: status < 300 ? "" : `gh: HTTP ${status}\n` };
}
const openPr = JSON.stringify({ number: 7, state: "open", merged: false, merge_commit_sha: "test-merge", draft: false, mergeable_state: "clean", head: { ref: "topic", sha: H1 }, base: { ref: "main" } });

describe("gh api adapter", () => {
  it("passes argv as an array to gh api, and merge sends the approved head as sha", async () => {
    const gh = scriptedGh({ "pulls/7/merge": JSON.stringify({ sha: "m1", merged: true }), "compare/": JSON.stringify({ behind_by: 0 }), "pulls/7": openPr });

    const result = await githubPort(ghCliWire(gh.exec)).merge(REPO, 7, H1, "squash");

    const merge = gh.calls.find((call) => call.args.includes("repos/octo/demo/pulls/7/merge"));
    expect(result).toEqual({ mergeSha: "m1", done: true });
    expect(merge?.args).toEqual(["api", "-i", "-X", "PUT", "repos/octo/demo/pulls/7/merge", "-f", `sha=${H1}`, "-f", "merge_method=squash"]);
    expect(gh.calls.every((call) => Array.isArray(call.args) && call.args[0] === "api")).toBe(true);
  });

  it("update-branch sends expected_head_sha", async () => {
    const gh = scriptedGh({ "compare/": JSON.stringify({ behind_by: 2 }), "pulls/7/update-branch": JSON.stringify({ message: "Updating" }), "pulls/7": openPr });

    const result = await githubPort(ghCliWire(gh.exec)).updateBranch(REPO, 7, H1);

    const update = gh.calls.find((call) => call.args.includes("repos/octo/demo/pulls/7/update-branch"));
    expect(result).toEqual({ done: true });
    expect(update?.args).toEqual(["api", "-i", "-X", "PUT", "repos/octo/demo/pulls/7/update-branch", "-f", `expected_head_sha=${H1}`]);
  });

  it("setPrBase sends one PATCH of pulls/{pr} whose body carries base and nothing else", async () => {
    const stacked = JSON.stringify({ ...JSON.parse(openPr), base: { ref: "stack/parent" } });
    const gh = scriptedGh({ "compare/": JSON.stringify({ behind_by: 0 }), "pulls/7": stacked });

    const result = await githubPort(ghCliWire(gh.exec)).setPrBase(REPO, 7, "main");

    const writes = gh.calls.filter((call) => call.args[2] === "-X");
    expect(result).toEqual({ done: true });
    expect(writes.map((call) => call.args)).toEqual([["api", "-i", "-X", "PATCH", "repos/octo/demo/pulls/7", "--input", "-"]]);
    expect(JSON.parse(writes[0]!.input!)).toEqual({ base: "main" });
  });

  it("setPrBase sends no PATCH for a PR already on the base, and refuses a bad base before any call", async () => {
    const gh = scriptedGh({ "compare/": JSON.stringify({ behind_by: 0 }), "pulls/7": openPr });
    const port = githubPort(ghCliWire(gh.exec));

    const result = await port.setPrBase(REPO, 7, "main");
    const before = gh.calls.length;
    await expect(port.setPrBase(REPO, 7, "main?x=1")).rejects.toThrow(/base/);

    expect(result).toEqual({ done: false, skipped: "unchanged" });
    expect(gh.calls.some((call) => call.args.includes("PATCH"))).toBe(false);
    expect(gh.calls.length).toBe(before);
  });

  it("setPrBase answers the same over the fake and over gh for a stacked, a retargeted and a merged PR", async () => {
    const cases = [
      { name: "stacked", state: "open", merged: false, baseRef: "stack/parent" },
      { name: "retargeted", state: "open", merged: false, baseRef: "main" },
      { name: "merged", state: "closed", merged: true, baseRef: "stack/parent" },
    ] as const;
    for (const { state, merged, baseRef } of cases) {
      const fake = fakeGitHub();
      const pr = fake.addPr({ headSha: H1, state, merged, baseRef });
      const wire = JSON.stringify({ ...JSON.parse(openPr), number: pr.number, state, merged, base: { ref: baseRef } });
      const gh = scriptedGh({ "compare/": JSON.stringify({ behind_by: 0 }), [`pulls/${pr.number}`]: wire });

      const overFake = await githubPort(fake.wire).setPrBase(REPO, pr.number, "main");
      const overGh = await githubPort(ghCliWire(gh.exec)).setPrBase(REPO, pr.number, "main");

      expect(overGh).toEqual(overFake);
      expect(gh.calls.filter((call) => call.args.includes("PATCH")).length).toBe(fake.baseChanges.length);
    }
  });

  it("sends the squash message as commit_title and commit_message when one is given", async () => {
    const gh = scriptedGh({ "pulls/7/merge": JSON.stringify({ sha: "m1", merged: true }), "compare/": JSON.stringify({ behind_by: 0 }), "pulls/7": openPr });

    await ghCliWire(gh.exec).merge(REPO, 7, H1, "squash", { subject: "Add it (#7)", body: "Line one\n\nRefs: #7" });

    const merge = gh.calls.find((call) => call.args.includes("repos/octo/demo/pulls/7/merge"));
    expect(merge?.args).toEqual(["api", "-i", "-X", "PUT", "repos/octo/demo/pulls/7/merge", "-f", `sha=${H1}`, "-f", "merge_method=squash", "-f", "commit_title=Add it (#7)", "-f", "commit_message=Line one\n\nRefs: #7"]);
  });

  it("maps REST merged_at to mergedAt, and null while the PR is open", async () => {
    const mergedPr = JSON.stringify({ ...JSON.parse(openPr), state: "closed", merged: true, merged_at: "2026-01-02T03:04:05Z" });
    const merged = scriptedGh({ [`compare/main...${H1}`]: JSON.stringify({ behind_by: 0 }), "pulls/7": mergedPr });
    const open = scriptedGh({ [`compare/main...${H1}`]: JSON.stringify({ behind_by: 0 }), "pulls/7": openPr });

    expect(await ghCliWire(merged.exec).getPr(REPO, 7)).toMatchObject({ merged: true, mergedAt: "2026-01-02T03:04:05Z" });
    expect(await ghCliWire(open.exec).getPr(REPO, 7)).toMatchObject({ merged: false, mergedAt: null });
  });

  it("a pull request answering an unknown state fails the read rather than reading as closed", async () => {
    const shouted = scriptedGh({ "compare/": JSON.stringify({ behind_by: 0 }), "pulls/7": JSON.stringify({ ...JSON.parse(openPr), state: "OPEN" }) });
    const missing = scriptedGh({ "compare/": JSON.stringify({ behind_by: 0 }), "pulls/7": JSON.stringify({ ...JSON.parse(openPr), state: undefined }) });

    await expect(ghCliWire(shouted.exec).getPr(REPO, 7)).rejects.toThrow(/state "OPEN", neither open nor closed/);
    await expect(ghCliWire(missing.exec).getPr(REPO, 7)).rejects.toThrow(/neither open nor closed/);
  });

  it("an open and a closed pull request read as such", async () => {
    const open = scriptedGh({ "compare/": JSON.stringify({ behind_by: 0 }), "pulls/7": openPr });
    const closed = scriptedGh({ "pulls/7": JSON.stringify({ ...JSON.parse(openPr), state: "closed" }) });

    expect((await ghCliWire(open.exec).getPr(REPO, 7)).state).toBe("open");
    expect((await ghCliWire(closed.exec).getPr(REPO, 7)).state).toBe("closed");
  });

  it("reads an armed auto_merge as autoMerge true, and an absent or null one as false", async () => {
    const armed = scriptedGh({ "compare/": JSON.stringify({ behind_by: 0 }), "pulls/7": JSON.stringify({ ...JSON.parse(openPr), auto_merge: { merge_method: "squash" } }) });
    const nulled = scriptedGh({ "compare/": JSON.stringify({ behind_by: 0 }), "pulls/7": JSON.stringify({ ...JSON.parse(openPr), auto_merge: null }) });
    const absent = scriptedGh({ "compare/": JSON.stringify({ behind_by: 0 }), "pulls/7": openPr });

    expect((await ghCliWire(armed.exec).getPr(REPO, 7)).autoMerge).toBe(true);
    expect((await ghCliWire(nulled.exec).getPr(REPO, 7)).autoMerge).toBe(false);
    expect((await ghCliWire(absent.exec).getPr(REPO, 7)).autoMerge).toBe(false);
  });

  it("reads behind from the compare API and never passes a token", async () => {
    const gh = scriptedGh({ [`compare/main...${H1}`]: JSON.stringify({ behind_by: 3 }), "pulls/7": openPr });

    const pr = await ghCliWire(gh.exec).getPr(REPO, 7);

    expect(pr).toMatchObject({ number: 7, headSha: H1, baseRef: "main", behind: true, mergeableState: "clean" });
    expect(gh.calls.flatMap((call) => call.args).some((arg) => /token|authorization/i.test(arg))).toBe(false);
  });

  it("reads a commit's parents, tree, committer date and message, and leaves the date out when GitHub omits it", async () => {
    const dated = scriptedGh({ [`git/commits/${H1}`]: JSON.stringify({ sha: H1, parents: [{ sha: "p1" }], tree: { sha: "t1" }, committer: { date: "2026-02-03T04:05:06Z" }, message: "Add x\n\n[skip ci]" }) });
    const undated = scriptedGh({ [`git/commits/${H1}`]: JSON.stringify({ sha: H1, parents: [] }) });

    const withDate = await ghCliWire(dated.exec).getCommit(REPO, H1);
    const withoutDate = await ghCliWire(undated.exec).getCommit(REPO, H1);

    expect(withDate).toEqual({ sha: H1, parents: ["p1"], tree: "t1", committedAt: "2026-02-03T04:05:06Z", message: "Add x\n\n[skip ci]" });
    expect(withoutDate).toEqual({ sha: H1, parents: [] });
  });

  it("reads required checks from the branch rules, merging every status-check rule", async () => {
    const rules = [
      { type: "pull_request", parameters: { required_approving_review_count: 0 } },
      { type: "required_status_checks", parameters: { strict_required_status_checks_policy: true, required_status_checks: [{ context: "validate" }, { context: "dag-check" }] } },
    ];
    const gh = scriptedGh({ "rules/branches/main": JSON.stringify(rules) });

    expect(await ghCliWire(gh.exec).getBranchRules(REPO, "main")).toEqual({ contexts: ["dag-check", "validate"], strict: true });
  });

  it("reads a context's app pin from a ruleset, and leaves an unpinned context out of the pins", async () => {
    const rules = [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "validate", integration_id: 15368 }, { context: "dag-check" }] } }];
    const gh = scriptedGh({ "rules/branches/main": JSON.stringify(rules) });

    expect(await ghCliWire(gh.exec).getBranchRules(REPO, "main")).toEqual({ contexts: ["dag-check", "validate"], strict: false, pins: { validate: [15368] } });
  });

  it("reads classic protection's contexts, strictness and app pins", async () => {
    const body = { strict: true, contexts: ["validate", "dag-check"], checks: [{ context: "validate", app_id: 15368 }, { context: "dag-check", app_id: -1 }] };
    const gh = scriptedGh({ "branches/main/protection/required_status_checks": JSON.stringify(body) });

    expect(await ghCliWire(gh.exec).getClassicRequiredChecks(REPO, "main")).toEqual({ contexts: ["dag-check", "validate"], strict: true, pins: { validate: [15368] } });
  });

  it("reads a 404 from classic protection as no required checks, and any other failure as an error", async () => {
    const absent = scriptedGh({ "protection/required_status_checks": { code: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)\n" } });
    const broken = scriptedGh({ "protection/required_status_checks": { code: 1, stdout: "", stderr: "gh: Server Error (HTTP 502)\n" } });

    expect(await ghCliWire(absent.exec).getClassicRequiredChecks(REPO, "main")).toEqual({ contexts: [], strict: false });
    await expect(ghCliWire(broken.exec).getClassicRequiredChecks(REPO, "main")).rejects.toThrow(/502/);
  });

  it("reads a free-plan 403 on either rules read as no required checks, marking the rules read as plan-refused, and any other 403 as an error", async () => {
    const upgrade = included(403, {}, { message: "Upgrade to GitHub Pro or make this repository public to enable this feature.", status: "403" });
    const forbidden = included(403, {}, { message: "Resource not accessible by integration", status: "403" });
    const free = scriptedGh({ "rules/branches/main": upgrade, "protection/required_status_checks": upgrade });
    const denied = scriptedGh({ "rules/branches/main": forbidden, "protection/required_status_checks": forbidden });

    expect(await ghCliWire(free.exec).getBranchRules(REPO, "main")).toEqual({ contexts: [], strict: false, planRefused: true });
    expect(await ghCliWire(free.exec).getClassicRequiredChecks(REPO, "main")).toEqual({ contexts: [], strict: false });
    await expect(ghCliWire(denied.exec).getBranchRules(REPO, "main")).rejects.toThrow(/403/);
    await expect(ghCliWire(denied.exec).getClassicRequiredChecks(REPO, "main")).rejects.toThrow(/403/);
  });

  it("refuses rules of an unexpected shape rather than read them as none", async () => {
    const gh = scriptedGh({ "rules/branches/main": JSON.stringify({ oops: 1 }) });

    await expect(ghCliWire(gh.exec).getBranchRules(REPO, "main")).rejects.toThrow(/unexpected shape/);
  });

  it("reads every page of the combined status as context and state", async () => {
    const statuses = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({ context: `ok${from + i}`, state: "success", id: from + i }));
    const gh = scriptedGhSequence([
      included(200, { link: `<https://api.github.com/repositories/1/commits/${H1}/status?page=2>; rel="next"` }, { state: "pending", total_count: 40, statuses: statuses(1, 30) }),
      included(200, {}, { state: "pending", total_count: 40, statuses: [...statuses(31, 9), { context: "slow", state: "pending", id: 99 }] }),
    ]);

    const read = await ghCliWire(gh.exec).listCommitStatuses(REPO, H1);

    expect(read).toHaveLength(40);
    expect(read.at(-1)).toEqual({ context: "slow", state: "pending", targetUrl: null, description: null, createdAt: null, updatedAt: null });
    expect(gh.calls[0]?.args[2]).toMatch(new RegExp(`^repos/${REPO}/commits/${H1}/status`));
  });

  it("maps a status's link, description and times, which gh pr checks prints", async () => {
    const posted = { context: "deploy", state: "failure", target_url: "https://ci.example.test/1", description: "Preview failed", created_at: "2026-03-02T11:00:00Z", updated_at: "2026-03-02T11:05:00Z" };
    const gh = scriptedGh({ "/status": JSON.stringify({ total_count: 1, statuses: [posted] }) });

    const [status] = await ghCliWire(gh.exec).listCommitStatuses(REPO, H1);

    expect(status).toEqual({ context: "deploy", state: "failure", targetUrl: "https://ci.example.test/1", description: "Preview failed", createdAt: "2026-03-02T11:00:00Z", updatedAt: "2026-03-02T11:05:00Z" });
  });

  it("refuses a combined status that lists fewer statuses than its total_count", async () => {
    const gh = scriptedGh({ "/status": JSON.stringify({ total_count: 40, statuses: [{ context: "ok", state: "success" }] }) });

    await expect(ghCliWire(gh.exec).listCommitStatuses(REPO, H1)).rejects.toThrow(/listed 1 of 40/);
  });

  it("expands an abbreviated sha through commits/{sha}, and reads GitHub's 422 for a missing commit as null", async () => {
    const found = scriptedGh({ "commits/abc1234": JSON.stringify({ sha: H1 }) });
    const missing = scriptedGh({ "commits/abc1234": { code: 1, stdout: "", stderr: "gh: No commit found for SHA: abc1234 (HTTP 422)\n" } });
    const broken = scriptedGh({ "commits/abc1234": { code: 1, stdout: "", stderr: "gh: Server Error (HTTP 502)\n" } });

    expect(await ghCliWire(found.exec).resolveCommit(REPO, "abc1234")).toBe(H1);
    expect(found.calls[0]?.args).toContain(`repos/${REPO}/commits/abc1234`);
    expect(await ghCliWire(missing.exec).resolveCommit(REPO, "abc1234")).toBeNull();
    await expect(ghCliWire(broken.exec, { sleep: async () => {} }).resolveCommit(REPO, "abc1234")).rejects.toThrow(/502/);
  });

  it("reads the branch endpoint's protected flag and throws when it is not a boolean", async () => {
    const off = scriptedGh({ "branches/main": JSON.stringify({ name: "main", protected: false }) });
    const missing = scriptedGh({ "branches/main": JSON.stringify({ name: "main" }) });

    expect(await ghCliWire(off.exec).getBranchProtected(REPO, "main")).toBe(false);
    await expect(ghCliWire(missing.exec).getBranchProtected(REPO, "main")).rejects.toThrow(/no boolean protected flag/);
  });

  it("throws a named error for a required_status_checks rule with no parameters, rather than reading no contexts", async () => {
    const gh = scriptedGh({ "rules/branches/main": JSON.stringify([{ type: "required_status_checks", ruleset_id: 12 }]) });

    await expect(ghCliWire(gh.exec).getBranchRules(REPO, "main")).rejects.toThrow(/required_status_checks rule has no required_status_checks list/);
  });

  it("reads the bypass of every ruleset behind a pull_request rule, and is true when each is bypassable", async () => {
    const review = { required_approving_review_count: 1 };
    const rules = [{ type: "pull_request", ruleset_id: 11, parameters: review }, { type: "pull_request", ruleset_id: 11, parameters: review }, { type: "required_status_checks", ruleset_id: 12 }];
    const gh = scriptedGh({ "rules/branches/main": JSON.stringify(rules), "rulesets/11": JSON.stringify({ current_user_can_bypass: "pull_requests_only" }) });

    expect(await ghCliWire(gh.exec).reviewRulesBypassable(REPO, "main")).toBe(true);
    expect(gh.calls.filter((call) => call.args.some((arg) => arg.includes("rulesets/")))).toHaveLength(1);
  });

  it("is false when any ruleset behind a pull_request rule says never", async () => {
    const review = { required_approving_review_count: 1 };
    const rules = [{ type: "pull_request", ruleset_id: 11, parameters: review }, { type: "pull_request", ruleset_id: 12, parameters: review }];
    const gh = scriptedGh({ "rules/branches/main": JSON.stringify(rules), "rulesets/11": JSON.stringify({ current_user_can_bypass: "always" }), "rulesets/12": JSON.stringify({ current_user_can_bypass: "never" }) });

    expect(await ghCliWire(gh.exec).reviewRulesBypassable(REPO, "main")).toBe(false);
  });

  it("is true when no pull_request rule applies", async () => {
    const gh = scriptedGh({ "rules/branches/main": JSON.stringify([{ type: "required_status_checks", ruleset_id: 12 }]) });

    expect(await ghCliWire(gh.exec).reviewRulesBypassable(REPO, "main")).toBe(true);
  });

  describe("with the three pull_request rules of a protected repo", () => {
    const rulesFor = (noPushCount: number) => [
      { type: "pull_request", ruleset_id: 23764740, parameters: { required_approving_review_count: 0 } },
      { type: "pull_request", ruleset_id: 24143885, parameters: { required_approving_review_count: noPushCount } },
      { type: "pull_request", ruleset_id: 24143887, parameters: { required_approving_review_count: 1 } },
    ];
    const bypass = { "rulesets/23764740": JSON.stringify({ current_user_can_bypass: "always" }), "rulesets/24143885": JSON.stringify({ current_user_can_bypass: "never" }), "rulesets/24143887": JSON.stringify({ current_user_can_bypass: "pull_requests_only" }) };

    it("is true when the never-bypass rule requires no review", async () => {
      const gh = scriptedGh({ "rules/branches/main": JSON.stringify(rulesFor(0)), ...bypass });

      expect(await ghCliWire(gh.exec).reviewRulesBypassable(REPO, "main")).toBe(true);
    });

    it("is false when the never-bypass rule requires one approval", async () => {
      const gh = scriptedGh({ "rules/branches/main": JSON.stringify(rulesFor(1)), ...bypass });

      expect(await ghCliWire(gh.exec).reviewRulesBypassable(REPO, "main")).toBe(false);
    });
  });

  it("throws when a ruleset read fails", async () => {
    const rules = [{ type: "pull_request", ruleset_id: 11, parameters: { required_approving_review_count: 1 } }];
    const gh = scriptedGh({ "rules/branches/main": JSON.stringify(rules), "rulesets/11": { code: 1, stdout: "", stderr: "gh: HTTP 500" } });

    await expect(ghCliWire(gh.exec).reviewRulesBypassable(REPO, "main")).rejects.toThrow();
  });

  it("follows the next-page link for check runs and reads the run id from the job URL, the app id and the head sha", async () => {
    const run = (id: number, name: string, app: number) => ({ id, name, status: "completed", conclusion: "success", started_at: "2026-01-01T00:00:00Z", head_sha: H1, details_url: `https://github.com/octo/demo/actions/runs/55/job/${id}`, html_url: null, app: { id: app } });
    const next = { link: '<https://api.github.com/repositories/9/commits/x/check-runs?per_page=100&page=2>; rel="next"' };
    const gh = scriptedGh({
      "page=2": included(200, {}, { check_runs: [run(2, "dag-check", 999)] }),
      "check-runs": included(200, next, { check_runs: [run(1, "validate", 15368)] }),
    });

    const runs = await ghCliWire(gh.exec).listCheckRuns(REPO, H1);

    expect(runs.map((one) => [one.name, one.workflowRunId, one.appId, one.headSha])).toEqual([["validate", 55, 15368, H1], ["dag-check", 55, 999, H1]]);
    expect(gh.calls[1]?.args).toEqual(["api", "-i", "repositories/9/commits/x/check-runs?per_page=100&page=2"]);
  });

  it("asks GitHub for every attempt only when the read is for attempt history", async () => {
    const gh = scriptedGh({ "check-runs": included(200, {}, { check_runs: [] }) });
    const wire = ghCliWire(gh.exec);

    await wire.listCheckRuns(REPO, H1);
    await wire.listCheckRuns(REPO, H1, "all");

    expect(gh.calls.map((call) => call.args.some((arg) => arg.includes("filter=all")))).toEqual([false, true]);
  });

  it("reads a missing ref as null and sends file content base64-encoded on stdin", async () => {
    const notFound = { code: 1, stdout: '{"message":"Not Found","status":"404"}', stderr: "gh: Not Found (HTTP 404)\n" };
    const gh = scriptedGh({ "git/ref/heads/": notFound, "contents/": JSON.stringify({ content: { sha: "blob2" } }) });
    const wire = ghCliWire(gh.exec);

    expect(await wire.getRef(REPO, "factory/doc-1")).toBeNull();
    await wire.putContent(REPO, { path: "docs/a.md", branch: "factory/doc-1", content: "héllo", message: "Edit", expectedBlobSha: "blob1" });

    const put = gh.calls.at(-1)!;
    expect(put.args).toEqual(["api", "-i", "-X", "PUT", "repos/octo/demo/contents/docs/a.md", "--input", "-"]);
    expect(JSON.parse(put.input!)).toEqual({ message: "Edit", content: Buffer.from("héllo").toString("base64"), branch: "factory/doc-1", sha: "blob1" });
  });

  it("surfaces any other gh failure as a GhError with its HTTP status", async () => {
    const gh = scriptedGh({ "pulls/7/merge": { code: 1, stdout: "", stderr: "gh: Head branch was modified (HTTP 409)\n" } });

    const failure = ghCliWire(gh.exec).merge(REPO, 7, H1, "squash");

    await expect(failure).rejects.toBeInstanceOf(GhError);
    await expect(failure).rejects.toMatchObject({ status: 409 });
  });
});

const H2 = fakeSha("head2");
const pull = { number: 7, changed_files: 0, state: "open", merged: false, merge_commit_sha: null, draft: false, mergeable_state: "clean", head: { ref: "topic", sha: H1, repo: { full_name: REPO } }, base: { ref: "main" } };

/** Answers by the REST path in argv, the element after `-X <method>`. */
const ROUTES: [RegExp, unknown][] = [
  [/pulls\/7\/merge$/, { sha: "m1" }],
  [/\/activity$/, []],
  [/\/merges$/, { sha: H2 }],
  [/pulls\/7\/update-branch$/, {}],
  [/pulls\/7$/, pull],
  [/pulls$/, [pull]],
  [/compare\//, { status: "behind", behind_by: 1, merge_base_commit: { sha: H2 }, files: [] }],
  [/issues\/7\/comments$/, []],
  [/pulls\/7\/reviews$/, []],
  [/pulls\/7\/reviews\/\d+\/dismissals$/, { id: 9 }],
  [/^user$/, { login: "octo" }],
  [/pulls\/7\/files$/, []],
  [/pulls\/7\/commits$/, []],
  [/^repos\/octo\/demo\/commits$/, []],
  [/git\/ref\/heads\//, { object: { sha: H1 } }],
  [/git\/refs/, undefined],
  [/contents\/snaps\/a\.png$/, { type: "file", sha: "blob3", size: 1, content: Buffer.from([0xff]).toString("base64"), encoding: "base64" }],
  [/contents\/docs$/, [{ type: "file", path: "docs/a.md", sha: "blob1" }]],
  [/contents\//, { path: "docs/a.md", sha: "blob1", content: Buffer.from("x").toString("base64"), encoding: "base64" }],
  [/rules\/branches\//, []],
  [/rulesets$/, []],
  [/branches\/main$/, { name: "main", protected: false }],
  [/check-runs$/, { check_runs: [] }],
  [/commits\/[0-9a-f]+\/status$/, { total_count: 0, statuses: [] }],
  [/^repos\/octo\/demo\/commits\/[0-9a-f]+$/, { sha: H1 }],
  [/git\/commits\//, { sha: H1, parents: [], tree: { sha: "t1" } }],
  [/git\/commits$/, { sha: H2 }],
  [/actions\/runs\/\d+$/, { status: "completed" }],
  [/rerun-failed-jobs$/, undefined],
  [/actions\/jobs\/\d+\/rerun$/, undefined],
  [/actions\/jobs\/\d+\/logs$/, "line 1\nline 2\nline 3\n"],
  [/actions\/jobs\/\d+$/, { id: 42, steps: [{ name: "Set up job", conclusion: "success", number: 1 }, { name: "Run pnpm test", conclusion: "failure", number: 2 }] }],
  [/^repos\/octo\/demo$/, { default_branch: "main" }],
  [/^graphql$/, { data: { repository: { pullRequest: { state: "OPEN", mergedAt: null, closedAt: null, reviews: { pageInfo: { hasNextPage: false }, nodes: [] }, commits: { pageInfo: { hasNextPage: false }, nodes: [] }, reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] }, timelineItems: { pageInfo: { hasNextPage: false }, nodes: [] } } } } }],
];

const pathOf = (args: readonly string[]): string => (args[2] === "-X" ? args[4] : args[2])?.split("?")[0] ?? "";

function routedGh(): { exec: GhExec; argv: (readonly string[])[] } {
  const argv: (readonly string[])[] = [];
  const exec: GhExec = async (args) => {
    argv.push(args);
    const route = ROUTES.find(([pattern]) => pattern.test(pathOf(args)));
    if (!route) return { code: 1, stdout: "", stderr: `no route for ${args.join(" ")} (HTTP 404)` };
    const body = typeof route[1] === "string" ? route[1] : route[1] === undefined ? "" : JSON.stringify(route[1]);
    return { code: 0, stdout: body, stderr: "" };
  };
  return { exec, argv };
}

/** Review-thread resolution and a force-push's replaced head exist only in GraphQL, so these are the methods that post to it. */
const GRAPHQL_METHODS = ["listReviewComments", "listForcePushes", "readPrOutcome"];

describe("gh api adapter, REST only", () => {
  it("drives every port method with argv that never names graphql or pr view, but for listReviewComments, listForcePushes and readPrOutcome", async () => {
    const gh = routedGh();
    const port = githubPort(ghCliWire(gh.exec, { appToken: async () => "app-token" }));
    const calls: Record<keyof typeof port, () => Promise<unknown>> = {
      getHeadSha: () => port.getHeadSha(REPO, "topic"),
      ensureBranch: () => port.ensureBranch(REPO, "topic", H1),
      deleteRef: () => port.deleteRef(REPO, { branch: "topic", repo: REPO }),
      getFile: () => port.getFile(REPO, "docs/a.md", "topic"),
      fileBytes: () => port.fileBytes(REPO, "snaps/a.png", "topic"),
      listFiles: () => port.listFiles(REPO, "docs", "topic"),
      putFile: () => port.putFile(REPO, { path: "docs/a.md", branch: "topic", content: "x", message: "m", expectedBlobSha: H2 }),
      findPr: () => port.findPr(REPO, "topic"),
      listOpenPrs: () => port.listOpenPrs(REPO, "to"),
      revalidateOpenPrs: () => port.revalidateOpenPrs(REPO, null),
      revalidateRef: () => port.revalidateRef(REPO, "main", null),
      revalidateRulesets: () => port.revalidateRulesets(REPO, null),
      openPr: () => port.openPr(REPO, { head: "topic", base: "main", title: "t", body: "b" }),
      getPr: () => port.getPr(REPO, 7),
      defaultBranch: () => port.defaultBranch(REPO),
      requiredChecks: () => port.requiredChecks(REPO, "main"),
      classicRequiredChecks: () => port.classicRequiredChecks(REPO, "main"),
      reviewRulesBypassable: () => port.reviewRulesBypassable(REPO, "main"),
      branchProtected: () => port.branchProtected(REPO, "main"),
      checkRuns: () => port.checkRuns(REPO, H1),
      checkRunAttempts: () => port.checkRunAttempts(REPO, H1),
      latestCheckRuns: () => port.latestCheckRuns(REPO, H1),
      createCheckRun: () => port.createCheckRun(REPO, { name: "n", headSha: H1, conclusion: "success", title: "t", summary: "s", externalId: "e" }),
      getCommit: () => port.getCommit(REPO, H1),
      refActivity: () => port.refActivity(REPO, "topic"),
      resolveCommit: () => port.resolveCommit(REPO, H1.slice(0, 7)),
      commitStatuses: () => port.commitStatuses(REPO, H1),
      jobLogTail: () => port.jobLogTail(REPO, 42, 2),
      jobSteps: () => port.jobSteps(REPO, 42),
      updateBranch: () => port.updateBranch(REPO, 7, H1),
      setPrBase: () => port.setPrBase(REPO, 7, "release"),
      closePr: () => port.closePr(REPO, 7),
      pushEmptyCommit: () => port.pushEmptyCommit(REPO, "topic", H1, "m"),
      merge: () => port.merge(REPO, 7, H1, "squash"),
      mergeIntoBranch: () => port.mergeIntoBranch(REPO, { branch: "topic", head: H1 }),
      rerunFailed: () => port.rerunFailed(REPO, 55),
      workflowRunStatus: () => port.workflowRunStatus(REPO, 55),
      rerunJob: () => port.rerunJob(REPO, 55, 42),
      listPrFiles: () => port.listPrFiles(REPO, 7),
      listPrCommits: () => port.listPrCommits(REPO, 7),
      getSquashSource: () => port.getSquashSource(REPO, 7),
      listDefaultBranchCommits: () => port.listDefaultBranchCommits(REPO, "2026-01-01T00:00:00Z"),
      compareFiles: () => port.compareFiles(REPO, "main", "topic"),
      listBranchCommits: () => port.listBranchCommits(REPO, "main", "topic"),
      actorLogin: () => port.actorLogin(),
      compareAncestry: () => port.compareAncestry(REPO, H1, H2),
      upsertComment: () => port.upsertComment(REPO, 7, "<!-- m -->", "<!-- m --> b"),
      listReviewComments: () => port.listReviewComments(REPO, 7),
      listForcePushes: () => port.listForcePushes(REPO, 7),
      readPrOutcome: () => port.readPrOutcome(REPO, 7),
      listReviews: () => port.listReviews(REPO, 7),
      createReview: () => port.createReview(REPO, 7, { commitId: H1, body: "b" }),
      dismissReview: () => port.dismissReview(REPO, 7, 9, "m"),
    };
    const graphqlCalls: string[] = [];

    for (const [name, call] of Object.entries(calls)) {
      const before = gh.argv.length;
      await call();
      if (gh.argv.slice(before).some((args) => args.some((arg) => /graphql/i.test(arg)))) graphqlCalls.push(name);
    }

    expect(Object.keys(calls).sort()).toEqual(Object.keys(port).sort());
    expect(gh.argv.every((args) => args[0] === "api")).toBe(true);
    expect(graphqlCalls).toEqual(GRAPHQL_METHODS);
    expect(gh.argv.filter((args) => args.join(" ").includes("pr view"))).toEqual([]);
  });

  it("reads the head repo, deletes a ref with DELETE, lists open PRs and tails a job log", async () => {
    const gh = routedGh();
    const wire = ghCliWire(gh.exec);
    const port = githubPort(wire);

    const open = await port.listOpenPrs(REPO);
    const deleted = await port.deleteRef(REPO, { branch: open[0]!.headRef, repo: open[0]!.headRepo });
    const log = await port.jobLogTail(REPO, 42, 2);

    expect(open).toMatchObject([{ number: 7, headRef: "topic", headRepo: REPO }]);
    expect(deleted).toEqual({ done: true });
    expect(log).toBe("line 2\nline 3");
    expect(gh.argv).toContainEqual(["api", "-i", "repos/octo/demo/pulls?state=open&per_page=100"]);
    expect(gh.argv).toContainEqual(["api", "-i", "-X", "DELETE", "repos/octo/demo/git/refs/heads/topic"]);
    expect(gh.argv).toContainEqual(["api", "-i", "repos/octo/demo/actions/jobs/42/logs", "--allow-escape-sequences"]);
  });

  it("reads an Actions job's steps in run order, each as its name and conclusion only", async () => {
    const gh = routedGh();

    const steps = await githubPort(ghCliWire(gh.exec)).jobSteps(REPO, 42);

    expect(steps).toEqual([{ name: "Set up job", conclusion: "success" }, { name: "Run pnpm test", conclusion: "failure" }]);
    expect(gh.argv).toContainEqual(["api", "-i", "repos/octo/demo/actions/jobs/42"]);
  });

  it("reads a job log whose colour codes make gh refuse it unless escape sequences are allowed, and returns it without them", async () => {
    const headers = ["HTTP/2.0 200 OK", "Content-Type: text/plain", "Content-Length: 40"].join("\r\n");
    const exec: GhExec = async (args) =>
      args.includes("--allow-escape-sequences")
        ? { code: 0, stdout: `${headers}\r\n\r\n2026-10-11T12:00:00.0000000Z \u001b[36;1mpnpm test\u001b[0m\n2026-10-11T12:00:01.0000000Z done\n`, stderr: "" }
        : { code: 1, stdout: `${headers}\r\n\r\n`, stderr: "the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway\n" };

    const log = await githubPort(ghCliWire(exec)).jobLogTail(REPO, 42, 5);

    expect(log).toBe("2026-10-11T12:00:00.0000000Z pnpm test\n2026-10-11T12:00:01.0000000Z done");
  });

  it("filters open PRs by head prefix", async () => {
    const other = { ...pull, number: 8, head: { ...pull.head, ref: "shepherd/x", sha: H2 } };
    const gh = scriptedGh({ "repos/octo/demo/pulls": JSON.stringify([pull, other]) });

    const open = await githubPort(ghCliWire(gh.exec)).listOpenPrs(REPO, "shepherd/");

    expect(open.map((pr) => pr.number)).toEqual([8]);
  });
});

type ThreadComment = { id: number; login: string | null; path: string; line: number | null; body: string };
const commentNodes = (comments: ThreadComment[], endCursor: string | null = null) => ({
  pageInfo: { hasNextPage: endCursor !== null, endCursor },
  nodes: comments.map((c) => ({ databaseId: c.id, body: c.body, path: c.path, line: c.line, authorAssociation: c.login === null ? "NONE" : "MEMBER", author: c.login === null ? null : { login: c.login } })),
});
const thread = (id: string, isResolved: boolean, comments: ThreadComment[], commentsCursor: string | null = null) => ({ id, isResolved, comments: commentNodes(comments, commentsCursor) });
const threadsPage = (nodes: unknown[], endCursor: string | null) => ({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes } } } } });

describe("gh api adapter, review comments", () => {
  it("reads every page of review threads and stamps each comment with its author's association and its thread's resolved state", async () => {
    const gh = scriptedGhSequence([
      included(200, {}, threadsPage([thread("T1", true, [{ id: 1, login: "alice", path: "a.ts", line: 3, body: "done" }])], "c1")),
      included(200, {}, threadsPage([thread("T2", false, [{ id: 2, login: null, path: "b.ts", line: null, body: "outdated" }])], null)),
    ]);

    const comments = await githubPort(ghCliWire(gh.exec)).listReviewComments(REPO, 7);

    expect(comments).toEqual([
      { id: 1, author: "alice", authorAssociation: "MEMBER", path: "a.ts", line: 3, body: "done", resolved: true },
      { id: 2, author: "", authorAssociation: "NONE", path: "b.ts", line: null, body: "outdated", resolved: false },
    ]);
    expect(gh.calls.map((call) => call.args.slice(0, 5).join(" "))).toEqual(["api -i -X POST graphql", "api -i -X POST graphql"]);
    expect(JSON.parse(gh.calls[1]!.input!).variables).toEqual({ owner: "octo", name: "demo", number: 7, cursor: "c1" });
  });

  it("reads a thread past its first page of comments by the thread's node id", async () => {
    const gh = scriptedGhSequence([
      included(200, {}, threadsPage([thread("T1", false, [{ id: 1, login: "alice", path: "a.ts", line: 1, body: "first" }], "k1")], null)),
      included(200, {}, { data: { node: { comments: commentNodes([{ id: 2, login: "bob", path: "a.ts", line: 1, body: "second" }]) } } }),
    ]);

    const comments = await githubPort(ghCliWire(gh.exec)).listReviewComments(REPO, 7);

    expect(comments.map((comment) => [comment.id, comment.resolved])).toEqual([
      [1, false],
      [2, false],
    ]);
    expect(JSON.parse(gh.calls[1]!.input!).variables).toEqual({ id: "T1", cursor: "k1" });
  });

  it("throws with GitHub's message when the query answers errors and no data", async () => {
    const gh = scriptedGhSequence([included(200, {}, { errors: [{ message: "Could not resolve to a PullRequest" }] })]);

    await expect(githubPort(ghCliWire(gh.exec)).listReviewComments(REPO, 7)).rejects.toThrow(/Could not resolve to a PullRequest/);
  });
});

describe("gh api adapter, conditional GETs", () => {
  const rules = [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "check" }] } }];

  it("sends the stored ETag and answers a 304 with the cached body", async () => {
    const answers = [included(200, { ETag: 'W/"e1"' }, rules), included(304, { ETag: '"e1"' }, undefined)];
    const gh = scriptedGhSequence(answers);
    const wire = ghCliWire(gh.exec);

    const first = await wire.getBranchRules(REPO, "main");
    const second = await wire.getBranchRules(REPO, "main");

    expect(second).toEqual(first);
    expect(second).toEqual({ contexts: ["check"], strict: false });
    expect(gh.calls[0]?.args).not.toContain("-H");
    expect(gh.calls[1]?.args.slice(-2)).toEqual(["-H", 'If-None-Match: W/"e1"']);
  });

  it("keeps following pages when the first page answers 304, from the cached Link", async () => {
    const link = { Link: '<https://api.github.com/repositories/9/pulls?state=open&page=2>; rel="next"' };
    const page2 = { ...pull, number: 8 };
    const answers = [included(200, { ETag: '"p1"', ...link }, [pull]), included(200, { ETag: '"p2"' }, [page2]), included(304, {}, undefined), included(304, {}, undefined)];
    const gh = scriptedGhSequence(answers);
    const wire = ghCliWire(gh.exec);

    await wire.listOpenPrs(REPO);
    const again = await wire.listOpenPrs(REPO);

    expect(again.map((pr) => pr.number)).toEqual([7, 8]);
    expect(gh.calls[3]?.args).toContain('If-None-Match: "p2"');
  });

  it("revalidates the open list with the caller's ETag and answers a 304 as not modified", async () => {
    const gh = scriptedGhSequence([included(200, { ETag: 'W/"o1"' }, [pull]), included(304, { ETag: 'W/"o1"' }, undefined)]);
    const port = githubPort(ghCliWire(gh.exec));

    const first = await port.revalidateOpenPrs(REPO, null);
    const second = await port.revalidateOpenPrs(REPO, 'W/"o1"');

    expect(first).toMatchObject({ notModified: false, etag: 'W/"o1"', prs: [{ number: 7, headSha: H1, behind: false }] });
    expect(second).toEqual({ notModified: true });
    expect(gh.calls[0]?.args).not.toContain("-H");
    expect(gh.calls[1]?.args.slice(-2)).toEqual(["-H", 'If-None-Match: W/"o1"']);
  });

  it("revalidates a branch tip with the caller's ETag and answers a 304 as not modified", async () => {
    const gh = scriptedGhSequence([included(200, { ETag: 'W/"r1"' }, { ref: "refs/heads/main", object: { sha: H1 } }), included(304, { ETag: 'W/"r1"' }, undefined)]);
    const port = githubPort(ghCliWire(gh.exec));

    const first = await port.revalidateRef(REPO, "main", null);
    const second = await port.revalidateRef(REPO, "main", 'W/"r1"');

    expect(first).toEqual({ notModified: false, sha: H1, etag: 'W/"r1"' });
    expect(second).toEqual({ notModified: true });
    expect(gh.calls[0]?.args).toEqual(["api", "-i", "repos/octo/demo/git/ref/heads/main"]);
    expect(gh.calls[1]?.args.slice(-2)).toEqual(["-H", 'If-None-Match: W/"r1"']);
  });

  it("reads a branch that answers 404 as a null tip with no ETag", async () => {
    const gh = scriptedGhSequence([included(404, {}, { message: "Not Found" })]);

    const read = await ghCliWire(gh.exec).revalidateRef(REPO, "gone", 'W/"r1"');

    expect(read).toEqual({ notModified: false, sha: null, etag: null });
  });

  it("revalidates the rulesets with the caller's ETag, mapping id to updated_at without a detail read", async () => {
    const list = [{ id: 11, name: "a", updated_at: "2026-10-01T00:00:00Z" }, { id: 12, name: "b", updated_at: "2026-10-02T00:00:00Z" }];
    const gh = scriptedGhSequence([included(200, { ETag: 'W/"s1"' }, list), included(304, { ETag: 'W/"s1"' }, undefined)]);
    const port = githubPort(ghCliWire(gh.exec));

    const first = await port.revalidateRulesets(REPO, null);
    const second = await port.revalidateRulesets(REPO, 'W/"s1"');

    expect(first).toEqual({ notModified: false, unreadable: false, rulesets: { 11: "2026-10-01T00:00:00Z", 12: "2026-10-02T00:00:00Z" }, etag: 'W/"s1"' });
    expect(second).toEqual({ notModified: true });
    expect(gh.calls).toHaveLength(2);
    expect(gh.calls[0]?.args).toEqual(["api", "-i", "repos/octo/demo/rulesets?per_page=100"]);
    expect(gh.calls[1]?.args.slice(-2)).toEqual(["-H", 'If-None-Match: W/"s1"']);
  });

  it("reads a ruleset's detail only when its list row lacks updated_at", async () => {
    const list = [{ id: 11, updated_at: "2026-10-01T00:00:00Z" }, { id: 12 }];
    const gh = scriptedGhSequence([included(200, { ETag: 'W/"s1"' }, list), included(200, {}, { id: 12, updated_at: "2026-10-03T00:00:00Z" })]);

    const read = await ghCliWire(gh.exec).revalidateRulesets(REPO, null);

    expect(read).toMatchObject({ rulesets: { 11: "2026-10-01T00:00:00Z", 12: "2026-10-03T00:00:00Z" } });
    expect(gh.calls.map((call) => pathOf(call.args))).toEqual(["repos/octo/demo/rulesets", "repos/octo/demo/rulesets/12"]);
  });

  it("surfaces a free-plan 403 on the rulesets as unreadable, and any other 403 as a failure", async () => {
    const upgrade = { message: "Upgrade to GitHub Pro or make this repository public to enable this feature." };
    const freePlan = scriptedGhSequence([included(403, {}, upgrade)]);
    const refused = scriptedGhSequence([included(403, {}, { message: "Resource not accessible by integration" })]);

    const read = await ghCliWire(freePlan.exec).revalidateRulesets(REPO, 'W/"s1"');

    expect(read).toEqual({ notModified: false, unreadable: true });
    expect(freePlan.calls[0]?.args.slice(-2)).toEqual(["-H", 'If-None-Match: W/"s1"']);
    await expect(ghCliWire(refused.exec).revalidateRulesets(REPO, null)).rejects.toMatchObject({ status: 403 });
  });

  it("carries each listed PR's title, and its empty body as an empty string", async () => {
    const gh = scriptedGhSequence([included(200, { ETag: 'W/"o1"' }, [{ ...pull, title: "Add the widget", body: null }])]);

    const read = await ghCliWire(gh.exec).revalidateOpenPrs(REPO, null);

    expect(read).toMatchObject({ notModified: false, prs: [{ number: 7, title: "Add the widget", body: "" }] });
  });

  it("answers a list longer than one page with every page and no ETag", async () => {
    const link = { Link: '<https://api.github.com/repositories/9/pulls?state=open&page=2>; rel="next"' };
    const gh = scriptedGhSequence([included(200, { ETag: '"p1"', ...link }, [pull]), included(200, { ETag: '"p2"' }, [{ ...pull, number: 8 }])]);

    const read = await ghCliWire(gh.exec).revalidateOpenPrs(REPO, null);

    expect(read).toMatchObject({ notModified: false, etag: null });
    expect(read.notModified ? [] : read.prs.map((pr) => pr.number)).toEqual([7, 8]);
  });

  it("refuses a next-page link that leaves api.github.com", async () => {
    const gh = scriptedGhSequence([included(200, { Link: '<https://evil.test/x?page=2>; rel="next"' }, [pull])]);

    await expect(ghCliWire(gh.exec).listOpenPrs(REPO)).rejects.toThrow(/outside https:\/\/api.github.com/);
  });

  it("reads a 404 status from the included status line", async () => {
    const gh = scriptedGhSequence([included(404, {}, { message: "Not Found" })]);

    expect(await ghCliWire(gh.exec).getRef(REPO, "gone")).toBeNull();
  });
});

function scriptedGhSequence(answers: GhResult[]): { exec: GhExec; calls: Call[] } {
  const calls: Call[] = [];
  const exec: GhExec = async (args, input) => {
    calls.push({ args, input });
    const answer = answers[calls.length - 1];
    if (!answer) throw new Error(`unexpected call ${calls.length}: ${args.join(" ")}`);
    return answer;
  };
  return { exec, calls };
}
