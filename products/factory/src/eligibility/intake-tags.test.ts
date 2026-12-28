import type { Task } from "@titan-design/pm";
import { describe, expect, it } from "vitest";
import { policyRefusals, type SelectionPolicy } from "./intake.js";

const policy: SelectionPolicy = { relax: [], intake: { minSeverity: "medium", expireDays: 28 }, today: "2026-11-18", stoppedPrs: new Set() };

function codes(tags: string[]): string[] {
  const task: Task = { id: "AL-1", title: "Synthetic", priority: 1, status: "open", created: "2026-11-10", updated: "2026-11-10", done_at: null, done_when: "A test shows it.", tags };
  return policyRefusals(task, undefined, [], policy).map((refusal) => refusal.code);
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
