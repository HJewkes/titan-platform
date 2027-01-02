import type { Task } from "@titan-design/pm";
import { describe, expect, it } from "vitest";
import { policyRefusals, type SelectionPolicy } from "./intake.js";

const policy: SelectionPolicy = { relax: [], intake: { minSeverity: "medium", expireDays: 28 }, today: "2026-11-18", stoppedPrs: new Set() };

const taskWith = (tags: string[]): Task => ({ id: "AL-1", title: "Synthetic", priority: 1, status: "open", created: "2026-11-10", updated: "2026-11-10", done_at: null, done_when: "A test shows it.", tags });

function codes(tags: string[]): string[] {
  return policyRefusals(taskWith(tags), undefined, [], policy).map((refusal) => refusal.code);
}

function depRefusals(task: Task) {
  return policyRefusals(task, undefined, [], { ...policy, depStates: new Map([["AL-2", "closed"]]) });
}

describe("tag refusals", () => {
  it("a task tagged superseded-at:M7 is refused as superseded", () => {
    expect(codes(["superseded-at:M7"])).toEqual(["superseded"]);
  });

  it("a parked task is refused as parked", () => {
    expect(codes(["parked"])).toEqual(["parked"]);
  });

  it("a task tagged blocked is refused as blocked", () => {
    expect(codes(["blocked"])).toEqual(["blocked"]);
  });

  it("a task tagged needs-decision is refused as owner-decision", () => {
    expect(codes(["needs-decision"])).toEqual(["owner-decision"]);
    expect(codes(["owner-ask"])).toEqual(["owner-decision"]);
  });

  it("a tag that only starts like a refusal tag refuses nothing", () => {
    expect(codes(["parked-later", "superseded", "owner-asked"])).toEqual([]);
  });
});

describe("dep tags that name no task id", () => {
  it.each(["dep:xx#9", "blocked-by:the-vendor"])("a task with no dep field tagged %s is refused as open-dep, naming the tag", (tag) => {
    expect(depRefusals(taskWith([tag]))).toEqual([{ code: "open-dep", detail: `tagged ${tag}, which names no task id` }]);
  });

  it("a task with a dep field is not refused for a stray tag", () => {
    expect(depRefusals({ ...taskWith(["dep:xx#9"]), dep: ["AL-2"] })).toEqual([]);
  });

  it("a dep tag naming a closed task refuses nothing", () => {
    expect(depRefusals(taskWith(["dep:AL-2"]))).toEqual([]);
  });

  it("a stray dep tag is not judged when dep states are not read", () => {
    expect(codes(["dep:xx#9"])).toEqual([]);
  });
});
