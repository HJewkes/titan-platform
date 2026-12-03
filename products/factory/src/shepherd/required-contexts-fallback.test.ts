import { fakeGitHub, fakeSha, ghCliWire, githubPort, successRun, type CommitStatus, type FakeGitHub } from "@titan-design/github";
import { describe, expect, it } from "vitest";
import { checksAt } from "../coordinator-evidence-read.js";
import { fakeLocator } from "../test-support/fakes.js";
import { decideAutoMerge, mergeEvidence, noFreezeStoreUntilTp523, type MergeEvidenceInput } from "./merge-facts.js";
import { configuredStatusContexts, withStatusChecks } from "./status-checks.js";

const REPO = "example-owner/private-repo";
const HEAD = fakeSha("fallback-head");
const GATE = "local-gate";
const REVIEWER = { agentId: "agent-rv-1", sessionId: "session-rv-1" };
const configured = configuredStatusContexts(() => ({ [REPO]: { statusContexts: [GATE] } }));
const unconfigured = configuredStatusContexts(() => ({}));
const status = (state: string): CommitStatus => ({ context: GATE, state, targetUrl: "https://ci.example/run/1", description: null, createdAt: null, updatedAt: null });

class Refusal {
  constructor(readonly stderr: string) {}
}

/** gh's stderr for a refused rules read; the real wire maps it, so these tests cover the answer production sees. */
const PRO_403 = new Refusal("gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)\n");
const OTHER_403 = new Refusal("gh: Resource not accessible by integration (HTTP 403)\n");

/** The rules read goes through the real gh wire, scripted to fail with `stderr`, as production's wire answers it. */
function refuseRulesWith(fake: FakeGitHub, { stderr }: Refusal): void {
  fake.wire.getBranchRules = ghCliWire(async () => ({ code: 1, stdout: "", stderr })).getBranchRules;
}

function evidenceInput(): MergeEvidenceInput {
  const locator = fakeLocator({ sourceId: "transcript-1" });
  return { runId: "run-1", repo: REPO, pr: 1, head: HEAD, verdict: { value: "MERGE", head: HEAD, locator }, resolver: REVIEWER, dispatchedReviewer: REVIEWER, seatGrants: ["merge-on-green-approve"] };
}

/** A PR whose CI is one commit status; `rules` is the rules read's refusal, or the contexts it answers. */
function world(rules: Refusal | string[], statuses: CommitStatus[], contextsFor = configured) {
  const fake = fakeGitHub({ repo: REPO });
  fake.addPr({ headSha: HEAD, mergeSha: fakeSha("fallback-merge") });
  fake.setRuns(HEAD, [successRun("validate", 1)]);
  fake.statuses.set(HEAD, statuses);
  fake.prFiles.set(1, [{ path: "src/a.ts", status: "modified" }]);
  if (rules instanceof Refusal) refuseRulesWith(fake, rules);
  else fake.rules.contexts = rules;
  const notes: string[] = [];
  return { port: withStatusChecks(githubPort(fake.wire), contextsFor, (line) => notes.push(line)), notes };
}

async function decided(rules: Refusal | string[], statuses: CommitStatus[], contextsFor = configured) {
  const { port, notes } = world(rules, statuses, contextsFor);
  const evidence = await mergeEvidence(port, evidenceInput(), noFreezeStoreUntilTp523);
  return { evidence, decision: decideAutoMerge(HEAD, evidence), notes };
}

describe("merge facts when the rules read is refused by GitHub's plan", () => {
  it("requires the configured status contexts, allows on a green status and a reviewer MERGE, and notes the source", async () => {
    const { evidence, decision, notes } = await decided(PRO_403, [status("success")]);

    expect(evidence.merge.requiredContexts).toEqual([GATE]);
    expect(evidence.requiredChecksUnknown).toBeUndefined();
    expect(decision).toMatchObject({ outcome: "allow", rule: { rowId: "MRG-AU-RV" } });
    expect(notes).toEqual([`required contexts of ${REPO}@main from config (rules unreadable: GitHub's free plan refused the read): ${GATE}`]);
  });

  it.each([["failed", [status("failure")]], ["pending", [status("pending")]], ["missing", []]])("does not allow when the configured status is %s", async (_name, statuses) => {
    const { evidence, decision } = await decided(PRO_403, statuses);

    expect(evidence.merge.requiredContexts).toEqual([GATE]);
    expect(decision.outcome).not.toBe("allow");
  });

  it("still needs the reviewer's MERGE verdict at this head", async () => {
    const { port } = world(PRO_403, [status("success")]);
    const base = evidenceInput();
    const input: MergeEvidenceInput = { ...base, verdict: { ...base.verdict, head: fakeSha("older-head") } };

    const evidence = await mergeEvidence(port, input, noFreezeStoreUntilTp523);

    expect(decideAutoMerge(HEAD, evidence).outcome).not.toBe("allow");
  });

  it("fails closed for a repo with no configured contexts", async () => {
    const { evidence, decision, notes } = await decided(PRO_403, [status("success")], unconfigured);

    expect(evidence.merge.requiredContexts).toEqual([]);
    expect(decision).toMatchObject({ outcome: "gate", rule: { rowId: "MRG-AU" } });
    expect(notes).toEqual([]);
  });

  it("fails closed on a 403 that is not the plan refusal, even with configured contexts", async () => {
    const { evidence, decision, notes } = await decided(OTHER_403, [status("success")]);

    expect(evidence.requiredChecksUnknown).toBe(`required checks of ${REPO}@main are unreadable: HTTP 403`);
    expect(decision).toMatchObject({ outcome: "gate", rule: { rowId: "required-checks-unknown" } });
    expect(notes).toEqual([]);
  });
});

describe("merge facts when the rules read succeeds", () => {
  it("keeps the rules' own contexts and never falls back to config", async () => {
    const { evidence, decision, notes } = await decided(["validate"], [status("success")]);

    expect(evidence.merge.requiredContexts).toEqual(["validate"]);
    expect(decision).toMatchObject({ outcome: "allow", rule: { rowId: "MRG-AU-RV" } });
    expect(notes).toEqual([]);
  });

  it("keeps an empty answer empty, so authority still refuses to auto-merge on no required contexts", async () => {
    const { evidence, decision, notes } = await decided([], [status("success")]);

    expect(evidence.merge.requiredContexts).toEqual([]);
    expect(evidence.requiredChecksUnknown).toBeUndefined();
    expect(decision.outcome).not.toBe("allow");
    expect(notes).toEqual([]);
  });
});

describe("the coordinator's checks read when the rules read is refused by GitHub's plan", () => {
  it("reads green from the configured status instead of unreadable", async () => {
    const { port } = world(PRO_403, [status("success")]);

    expect(await checksAt(port, REPO, "main", HEAD)).toEqual({ state: "green", failing: [] });
  });

  it("reads failing from a failed configured status", async () => {
    const { port } = world(PRO_403, [status("failure")]);

    expect(await checksAt(port, REPO, "main", HEAD)).toEqual({ state: "failing", failing: [GATE] });
  });

  it("stays unreadable for a repo with no configured contexts", async () => {
    const { port } = world(PRO_403, [status("success")], unconfigured);

    expect(await checksAt(port, REPO, "main", HEAD)).toEqual({ state: "unreadable", failing: [] });
  });
});
