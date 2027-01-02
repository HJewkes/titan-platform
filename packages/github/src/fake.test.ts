import { describe, expect, it } from "vitest";
import { FakeHttpError, fakeGitHub, fakeSha, successRun } from "./fake.js";
import { GitHubConflictError, githubPort } from "./port.js";

const REPO = "octo/demo";
const H1 = fakeSha("head1");
const H2 = fakeSha("head2");
const BASE = fakeSha("base");
const ADVANCED = fakeSha("advanced1");

describe("check-then-act port over the fake", () => {
  it("ensureBranch on an existing branch is a no-op that keeps the branch's sha", async () => {
    const fake = fakeGitHub();
    const port = githubPort(fake.wire);

    const first = await port.ensureBranch(REPO, "factory/doc-1", BASE);
    fake.refs.set("factory/doc-1", ADVANCED);
    const again = await port.ensureBranch(REPO, "factory/doc-1", BASE);

    expect(first).toEqual({ sha: BASE, done: true });
    expect(again).toEqual({ sha: ADVANCED, done: false, skipped: "exists" });
    expect(fake.effects.createRef).toBe(1);
  });

  it("putFile with identical content is a no-op; a changed blob underneath is a conflict", async () => {
    const fake = fakeGitHub();
    const port = githubPort(fake.wire);
    const request = { path: "docs/a.md", branch: "main", content: "new", message: "Edit", expectedBlobSha: null };

    const first = await port.putFile(REPO, request);
    const again = await port.putFile(REPO, request);
    const stale = port.putFile(REPO, { ...request, content: "newer" });

    expect(first.done).toBe(true);
    expect(again).toEqual({ blobSha: first.blobSha, done: false, skipped: "unchanged" });
    await expect(stale).rejects.toBeInstanceOf(GitHubConflictError);
    expect(fake.effects.putContent).toBe(1);
  });

  it("openPr finds the PR a crashed attempt already opened, even after it merged", async () => {
    const fake = fakeGitHub();
    const port = githubPort(fake.wire);
    fake.refs.set("topic", H1);
    const request = { head: "topic", base: "main", title: "T", body: "B" };

    const opened = await port.openPr(REPO, request);
    await port.merge(REPO, opened.pr.number, H1, "squash");
    const again = await port.openPr(REPO, request);

    expect(again).toMatchObject({ done: false, skipped: "exists", pr: { number: opened.pr.number, merged: true } });
    expect(fake.effects.createPr).toBe(1);
  });

  it("merge is a no-op on a merged PR and returns the stored merge sha", async () => {
    const fake = fakeGitHub();
    const port = githubPort(fake.wire);
    const pr = fake.addPr({ headSha: H1 });

    const first = await port.merge(REPO, pr.number, H1, "squash");
    const again = await port.merge(REPO, pr.number, H1, "squash");

    expect(again).toEqual({ mergeSha: first.mergeSha, done: false, skipped: "merged" });
    expect(fake.effects.merge).toBe(1);
  });

  it("moves the base branch to the merge sha when a PR merges, as GitHub does", async () => {
    const fake = fakeGitHub();
    const port = githubPort(fake.wire);
    const pr = fake.addPr({ headSha: H1 });

    const { mergeSha } = await port.merge(REPO, pr.number, H1, "squash");

    expect(await port.getHeadSha(REPO, pr.baseRef)).toBe(mergeSha);
  });

  it("stamps mergedAt when a PR merges, and leaves it null until then", async () => {
    const fake = fakeGitHub();
    const port = githubPort(fake.wire);
    const pr = fake.addPr({ headSha: H1 });
    expect(pr.mergedAt).toBeNull();

    await port.merge(REPO, pr.number, H1, "squash");

    expect(fake.pr(pr.number).mergedAt).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
    expect(fake.addPr({ headSha: H2, merged: true }).mergedAt).not.toBeNull();
  });

  it("merge refuses a head other than the one named, without calling GitHub's merge", async () => {
    const fake = fakeGitHub();
    const pr = fake.addPr({ headSha: H1 });
    fake.pushHead(pr.number, fakeSha("foreign1"));

    const result = await githubPort(fake.wire).merge(REPO, pr.number, H1, "squash");

    expect(result).toMatchObject({ done: false, skipped: "head-moved" });
    expect(fake.calls).not.toContain("merge");
  });

  it("updateBranch skips a head that moved, a branch that is current, and a merged PR", async () => {
    const fake = fakeGitHub();
    const port = githubPort(fake.wire);
    const behind = fake.addPr({ headSha: H1, behind: true });
    const current = fake.addPr({ headSha: H2 });

    const done = await port.updateBranch(REPO, behind.number, H1);
    const moved = await port.updateBranch(REPO, behind.number, H1);
    const upToDate = await port.updateBranch(REPO, current.number, H2);

    expect([done, moved, upToDate]).toEqual([{ done: true }, { done: false, skipped: "head-moved" }, { done: false, skipped: "up-to-date" }]);
    expect(fake.effects.updateBranch).toBe(1);
  });

  it("updateBranch continues after one empty-body failure and sends the PUT twice", async () => {
    const fake = fakeGitHub();
    const pr = fake.addPr({ headSha: H1, behind: true });
    fake.updateBranchFaults = [{ error: new SyntaxError("Unexpected end of JSON input") }];

    const result = await githubPort(fake.wire).updateBranch(REPO, pr.number, H1);

    expect(result).toEqual({ done: true });
    expect(fake.updateBranchFaults).toEqual([]);
    expect(fake.effects.updateBranch).toBe(1);
  });

  it("updateBranch reads a retry's 422 head mismatch as done when the first PUT landed", async () => {
    const fake = fakeGitHub();
    const pr = fake.addPr({ headSha: H1, behind: true });
    fake.updateBranchFaults = [{ error: new FakeHttpError(502, "bad gateway"), lands: true }];

    const result = await githubPort(fake.wire).updateBranch(REPO, pr.number, H1);

    expect(result).toEqual({ done: true });
    expect(fake.effects.updateBranch).toBe(1);
  });

  it("updateBranch rethrows the original error when both PUTs fail", async () => {
    const fake = fakeGitHub();
    const pr = fake.addPr({ headSha: H1, behind: true });
    const first = new SyntaxError("Unexpected end of JSON input");
    fake.updateBranchFaults = [{ error: first }, { error: new FakeHttpError(500, "boom") }];

    await expect(githubPort(fake.wire).updateBranch(REPO, pr.number, H1)).rejects.toBe(first);
  });

  it("setPrBase records each retarget once and moves the PR's base; a repeat or a merged PR skips", async () => {
    const fake = fakeGitHub();
    const port = githubPort(fake.wire);
    fake.refs.set("stack/parent", H1);
    const child = fake.addPr({ headSha: H2, baseRef: "stack/parent" });
    const landed = fake.addPr({ headSha: H1, baseRef: "stack/parent", merged: true, state: "closed" });

    const first = await port.setPrBase(REPO, child.number, "main");
    const again = await port.setPrBase(REPO, child.number, "main");
    const merged = await port.setPrBase(REPO, landed.number, "main");

    expect([first, again, merged]).toEqual([{ done: true }, { done: false, skipped: "unchanged" }, { done: false, skipped: "merged" }]);
    expect(fake.baseChanges).toEqual([{ number: child.number, base: "main" }]);
    expect(fake.pr(child.number).baseRef).toBe("main");
  });

  it("the fake refuses a retarget onto a branch that does not exist, as GitHub does", async () => {
    const fake = fakeGitHub();
    const pr = fake.addPr({ headSha: H1, baseRef: "stack/parent" });

    await expect(githubPort(fake.wire).setPrBase(REPO, pr.number, "gone")).rejects.toMatchObject({ status: 422 });
    expect(fake.baseChanges).toEqual([]);
    expect(fake.pr(pr.number).baseRef).toBe("stack/parent");
  });

  it("deleting a branch closes the open PR based on it and leaves a PR on another base open", async () => {
    const fake = fakeGitHub();
    fake.refs.set("stack/parent", H1);
    const child = fake.addPr({ headSha: H2, baseRef: "stack/parent" });
    const sibling = fake.addPr({ headSha: H1, headRef: "stack/parent" });

    await fake.wire.deleteRef(REPO, "stack/parent");

    expect(fake.pr(child.number).state).toBe("closed");
    expect(fake.pr(sibling.number).state).toBe("open");
    expect(fake.refs.has("stack/parent")).toBe(false);
  });

  it("rerunFailed does nothing while the run is already re-running", async () => {
    const fake = fakeGitHub();
    const port = githubPort(fake.wire);

    const first = await port.rerunFailed(REPO, 55);
    const again = await port.rerunFailed(REPO, 55);

    expect([first, again]).toEqual([{ done: true }, { done: false, skipped: "in-progress" }]);
    expect(fake.effects.rerunFailedJobs).toBe(1);
  });

  it("reads a run with a job still open as that job's status", async () => {
    const fake = fakeGitHub();
    fake.setRuns(H1, [{ ...successRun("validate", 42), status: "in_progress", conclusion: null, workflowRunId: 55 }, successRun("lint", 43)]);
    const port = githubPort(fake.wire);

    expect([await port.workflowRunStatus(REPO, 55), await port.workflowRunStatus(REPO, 1043)]).toEqual(["in_progress", "completed"]);
  });

  it("rerunJob reruns one job of a completed run once, and skips while that run is queued again", async () => {
    const fake = fakeGitHub();
    fake.setRuns(H1, [{ ...successRun("validate", 42), status: "in_progress", conclusion: null, workflowRunId: 55 }]);
    fake.runStatuses.set(55, "completed");
    const port = githubPort(fake.wire);

    const first = await port.rerunJob(REPO, 55, 42);
    const again = await port.rerunJob(REPO, 55, 42);

    expect([first, again]).toEqual([{ done: true }, { done: false, skipped: "in-progress" }]);
    expect(fake.jobReruns).toEqual([42]);
    expect(await port.workflowRunStatus(REPO, 55)).toBe("queued");
  });
});

describe("review comments over the fake", () => {
  it("lists the PR's review comments, resolved ones included, as copies", async () => {
    const fake = fakeGitHub();
    const comment = { id: 1, author: "alice", authorAssociation: "MEMBER", path: "a.ts", line: 3, body: "nit", resolved: true };
    fake.reviewComments.set(7, [comment]);
    const port = githubPort(fake.wire);

    const listed = await port.listReviewComments(REPO, 7);
    listed[0]!.body = "changed";

    expect(await port.listReviewComments(REPO, 7)).toEqual([comment]);
    expect(await port.listReviewComments(REPO, 8)).toEqual([]);
    await expect(port.listReviewComments(REPO, 0)).rejects.toThrow();
  });
});

describe("conditional open-PR list over the fake", () => {
  it("answers 304 while the rows are unchanged, counts it, and ignores mergeable state as GitHub's list does", async () => {
    const fake = fakeGitHub();
    const pr = fake.addPr({ headSha: H1, mergeableState: "clean" });
    const port = githubPort(fake.wire);

    const first = await port.revalidateOpenPrs(REPO, null);
    const etag = first.notModified ? null : first.etag;
    fake.pr(pr.number).mergeableState = "blocked";
    const unchanged = await port.revalidateOpenPrs(REPO, etag);
    fake.pushHead(pr.number, H2);
    const moved = await port.revalidateOpenPrs(REPO, etag);

    expect(first).toMatchObject({ notModified: false, prs: [{ headSha: H1, mergeableState: "unknown", behind: false }] });
    expect(unchanged).toEqual({ notModified: true });
    expect(moved).toMatchObject({ notModified: false, prs: [{ headSha: H2 }] });
    expect(fake.calls.filter((call) => call === "revalidateOpenPrs")).toHaveLength(3);
    expect(fake.notModified).toBe(1);
  });
});

describe("conditional ref and rulesets reads over the fake", () => {
  it("answers 304 for an unchanged branch tip, a new ETag once it moves, and a null tip for a missing branch", async () => {
    const fake = fakeGitHub();
    const port = githubPort(fake.wire);

    const first = await port.revalidateRef(REPO, "main", null);
    const etag = first.notModified ? null : first.etag;
    const unchanged = await port.revalidateRef(REPO, "main", etag);
    fake.refs.set("main", ADVANCED);
    const moved = await port.revalidateRef(REPO, "main", etag);
    const missing = await port.revalidateRef(REPO, "gone", etag);

    expect(first).toMatchObject({ notModified: false, sha: BASE });
    expect(unchanged).toEqual({ notModified: true });
    expect(moved).toMatchObject({ notModified: false, sha: ADVANCED });
    expect(missing).toEqual({ notModified: false, sha: null, etag: null });
    expect(fake.notModified).toBe(1);
  });

  it("answers rulesets by id until one is updated, then a new list; a free-plan repo answers unreadable", async () => {
    const fake = fakeGitHub();
    fake.rulesets.set(11, "2026-10-01T00:00:00Z");
    const port = githubPort(fake.wire);

    const first = await port.revalidateRulesets(REPO, null);
    const etag = first.notModified || first.unreadable ? null : first.etag;
    const unchanged = await port.revalidateRulesets(REPO, etag);
    fake.rulesets.set(11, "2026-10-05T00:00:00Z");
    const updated = await port.revalidateRulesets(REPO, etag);
    fake.rulesetsFreePlan = true;
    const freePlan = await port.revalidateRulesets(REPO, etag);

    expect(first).toMatchObject({ notModified: false, unreadable: false, rulesets: { 11: "2026-10-01T00:00:00Z" } });
    expect(unchanged).toEqual({ notModified: true });
    expect(updated).toMatchObject({ rulesets: { 11: "2026-10-05T00:00:00Z" } });
    expect(freePlan).toEqual({ notModified: false, unreadable: true });
    expect(fake.calls.filter((call) => call === "revalidateRulesets")).toHaveLength(4);
    expect(fake.notModified).toBe(1);
  });
});

describe("review write effects over the fake", () => {
  const approval = { commitId: H1, body: "ok" };

  it("counts one createReview and one dismissal", async () => {
    const fake = fakeGitHub();
    fake.addPr({ headSha: H1 });
    const port = githubPort(fake.wire);

    const { id } = await port.createReview(REPO, 1, approval);
    expect(fake.effects.createReview).toBe(1);
    expect(fake.effects.dismissReview).toBe(0);
    await port.dismissReview(REPO, 1, id, "stale");

    expect(fake.effects.createReview).toBe(1);
    expect(fake.effects.dismissReview).toBe(1);
  });

  it("does not count a createReview or dismissal that a fault rejected before it landed", async () => {
    const fake = fakeGitHub();
    fake.addPr({ headSha: H1 });
    const port = githubPort(fake.wire);
    fake.createReviewFaults = [{ error: new FakeHttpError(502, "lost") }];

    await expect(port.createReview(REPO, 1, approval)).rejects.toThrow(/lost/);
    expect(fake.effects.createReview).toBe(0);

    const { id } = await port.createReview(REPO, 1, approval);
    fake.dismissReviewFaults = [{ error: new FakeHttpError(502, "lost") }];
    await expect(port.dismissReview(REPO, 1, id, "stale")).rejects.toThrow(/lost/);
    expect(fake.effects.dismissReview).toBe(0);
  });

  it("counts a createReview that a lands fault rejected after it landed", async () => {
    const fake = fakeGitHub();
    fake.addPr({ headSha: H1 });
    const port = githubPort(fake.wire);
    fake.createReviewFaults = [{ error: new FakeHttpError(502, "lost after"), lands: true }];

    await expect(port.createReview(REPO, 1, approval)).rejects.toThrow(/lost after/);

    expect(fake.effects.createReview).toBe(1);
    expect(await port.listReviews(REPO, 1)).toHaveLength(1);
  });

  it("counts a dismissal that a lands fault rejected after it landed", async () => {
    const fake = fakeGitHub();
    fake.addPr({ headSha: H1 });
    const port = githubPort(fake.wire);
    const { id } = await port.createReview(REPO, 1, approval);
    fake.dismissReviewFaults = [{ error: new FakeHttpError(502, "lost after"), lands: true }];

    await expect(port.dismissReview(REPO, 1, id, "stale")).rejects.toThrow(/lost after/);

    expect(fake.effects.dismissReview).toBe(1);
    expect((await port.listReviews(REPO, 1))[0]?.state).toBe("DISMISSED");
  });
});

describe("branch reads over the fake", () => {
  it("rejects a protected-flag read for a branch that does not exist with a 404", async () => {
    const fake = fakeGitHub();

    const outcome = await fake.wire.getBranchProtected(REPO, "gone").catch((error: unknown) => error);

    expect(outcome).toBeInstanceOf(FakeHttpError);
    expect(outcome).toMatchObject({ status: 404, message: "HTTP 404: Branch not found" });
    expect(fake.calls).toContain("getBranchProtected");
  });
});
