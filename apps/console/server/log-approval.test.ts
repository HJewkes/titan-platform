import { describe, expect, it } from "vitest";
import { approvalOf } from "./log-approval.js";

const gate = (status: string, resolvedBy: string | null, stepId = "approve-merge") => ({ kind: "gate", stepId, gateId: `run-1/${stepId}`, status, resolvedBy });
const verdict = (value: string) => ({ kind: "verdict", stepId: "sh-await-verdict", verdict: value, headSha: null });
const MERGED = { kind: "step", stepId: "merge", status: "done" };

describe("a merged PR's approval", () => {
  it.each(["owner-terminal:cli", "owner-remote:console"])("reads the tap of %s on the merge gate as the owner's", (resolvedBy) => {
    expect(approvalOf([verdict("MERGE"), gate("resolved", resolvedBy), MERGED])).toEqual({ approval: "owner" });
  });

  it("reads a tap on a later merge gate as the owner's", () => {
    expect(approvalOf([verdict("MERGE"), gate("cancelled", null), gate("resolved", "owner-remote:console", "approve-merge:1"), MERGED])).toEqual({ approval: "owner" });
  });

  it("an owner tap is never claimed when the timeline holds none", () => {
    const withoutTap = [
      [],
      [MERGED],
      [gate("cancelled", null), { kind: "wake" }],
      [gate("pending", null)],
      [gate("resolved", "coordinator:seat-1"), MERGED],
      [gate("resolved", "owner-remote:console", "await-new-head"), MERGED],
    ];

    expect(withoutTap.map((entries) => approvalOf(entries).approval)).toEqual(withoutTap.map(() => "unrecorded"));
  });

  it("reads a merge Shepherd made on a MERGE verdict as the reviewer's", () => {
    expect(approvalOf([verdict("FIX_FIRST"), verdict("MERGE"), MERGED])).toEqual({ approval: "reviewer" });
  });

  it("gives the merge to the reviewer when a verdict followed the owner's tap", () => {
    expect(approvalOf([verdict("MERGE"), gate("resolved", "owner-remote:console"), verdict("MERGE"), MERGED])).toEqual({ approval: "reviewer" });
  });

  it("records no reviewer when the last verdict was FIX_FIRST or Shepherd did not merge", () => {
    expect([approvalOf([verdict("MERGE"), verdict("FIX_FIRST"), MERGED]), approvalOf([verdict("MERGE")])]).toEqual([{ approval: "unrecorded" }, { approval: "unrecorded" }]);
  });

  it("names the rule a release recorded", () => {
    expect(approvalOf([verdict("MERGE"), { kind: "decision", rule: "low-tier" }, MERGED])).toEqual({ approval: "reviewer", rule: "low-tier" });
    expect(approvalOf([verdict("MERGE"), { kind: "decision", rule: "plan-approval" }, MERGED])).toEqual({ approval: "plan", rule: "plan-approval" });
  });
});
