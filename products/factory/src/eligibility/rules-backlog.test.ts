import type { Bet, Freeze, Task } from "@titan-design/pm";
import { describe, expect, it } from "vitest";
import { evaluateEligibility, type PlanView } from "./rules.js";

function bet(n: number, order: number, tasks?: string[]): Bet {
  const prediction = { metric: "lead time", direction: "decrease" as const, baseline: 4, expected: 2, read_by: "2026-11-30" };
  return { id: `alpha/B${n}`, initiative: "alpha", week: "2026-W47", outcome: "alpha/faster-landing", order, prediction, state: "selected", ...(tasks ? { tasks } : { selector: "area:x" }) };
}

function task(n: number, fields: Partial<Task> = {}): Task {
  return {
    id: `AL-${n}`,
    title: `Synthetic task ${n}`,
    priority: 1,
    status: "open",
    created: "2026-11-01",
    updated: "2026-11-01",
    done_at: null,
    done_when: "A test shows the thing.",
    bet: "alpha/B1",
    fold: "independent",
    owner_steps: [],
    ...fields,
  };
}

function freeze(fields: Partial<Freeze>): Freeze {
  const base = { id: "alpha/F1", initiative: "alpha", reason: "Hold the area", end_condition: { kind: "owner" as const }, set_by: "owner" as const, intent_ref: "D1", quote_ref: "msg:1" };
  return { ...base, tag: "frozen-area", ...fields };
}

function plan(fields: Partial<PlanView> = {}): PlanView {
  return { initiative: "alpha", bets: [bet(1, 1, ["alpha/AL-1", "alpha/AL-2", "alpha/AL-3"])], freezes: [], outOfScope: [], ...fields };
}

const codesOf = (result: ReturnType<typeof evaluateEligibility>, id: string) =>
  result.refused.find((refused) => refused.id === id)?.refusals.map((refusal) => refusal.code);

describe("the backlog basis", () => {
  const backlog = (fields: Partial<PlanView> = {}): PlanView => plan({ bets: [], basis: "backlog", ...fields });

  it("admits a task with done_when and no bet, fold or owner_steps", () => {
    const result = evaluateEligibility([task(1, { bet: undefined, fold: undefined, owner_steps: undefined })], backlog());

    expect(result.refused).toEqual([]);
    expect(result.eligible.map((entry) => [entry.task.id, entry.bet])).toEqual([["AL-1", undefined]]);
  });

  it("still refuses a task with no done_when, a frozen one and an out-of-scope one", () => {
    const record = { id: "alpha/X1", initiative: "alpha", statement: "No mobile app", intent_ref: "D2", quote_ref: "msg:2", date: "2026-11-01" };
    const tasks = [task(1, { done_when: undefined }), task(2, { tags: ["frozen-area"] }), task(3, { tags: ["alpha/X1"] })];

    const result = evaluateEligibility(tasks, backlog({ freezes: [freeze({})], outOfScope: [record] }));

    expect(result.eligible).toEqual([]);
    expect(["AL-1", "AL-2", "AL-3"].map((id) => codesOf(result, id))).toEqual([["no-done-when"], ["frozen"], ["out-of-scope"]]);
  });

  it("resolves a task to the bet that lists it, never to one the task only names", () => {
    const result = evaluateEligibility([task(4), task(1, { bet: undefined })], backlog({ bets: [bet(1, 1, ["alpha/AL-1"])] }));

    expect(result.eligible.map((entry) => [entry.task.id, entry.bet?.id])).toEqual([
      ["AL-1", "alpha/B1"],
      ["AL-4", undefined],
    ]);
  });
});
