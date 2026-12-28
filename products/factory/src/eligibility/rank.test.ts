import type { Bet, Task } from "@titan-design/pm";
import { describe, expect, it } from "vitest";
import { allocateSlots, explainRank, RankSchema, rankOrder, rankTask, type RankFacts } from "./rank.js";

const TODAY = "2026-11-18";

function task(n: number, fields: Partial<Task> = {}): Task {
  return { id: `AL-${n}`, title: `Synthetic task ${n}`, priority: 1, status: "open", created: "2026-11-11", updated: "2026-11-11", done_at: null, ...fields };
}

function bet(state: Bet["state"]): Bet {
  const prediction = { metric: "lead time", direction: "decrease" as const, baseline: 4, expected: 2, read_by: "2026-11-30" };
  return { id: "alpha/B1", initiative: "alpha", week: "2026-W47", outcome: "alpha/faster-landing", order: 1, prediction, state, tasks: ["alpha/AL-1"] };
}

const facts = (extra: Partial<RankFacts> = {}): RankFacts => ({ initiative: "alpha", today: TODAY, openTasks: [], ...extra });

const rules = RankSchema.parse({});

const why = (of: Task, extra: Partial<RankFacts> = {}, inBet?: Bet) => rankTask({ task: of, ...(inBet && { bet: inBet }) }, facts(extra), rules);

const order = (tasks: Task[], extra: Partial<RankFacts> = {}) =>
  tasks
    .map((entry) => ({ task: entry, why: why(entry, extra) }))
    .sort(rankOrder)
    .map((entry) => entry.task.id);

describe("rank v2", () => {
  it("a high-severity 1-point task outranks an older low-severity 8-point task in the same direction tier", () => {
    const old = task(1, { severity: "low", estimate: 8, created: "2026-09-01" });
    const urgent = task(2, { severity: "high", estimate: 1 });

    expect(order([old, urgent])).toEqual(["AL-2", "AL-1"]);
  });

  it("direction tier 3 outranks any score in tier 0", () => {
    const quoted = task(1, { severity: "low", estimate: 100 });
    const huge = task(2, { severity: "critical", estimate: 0.1 });

    expect(order([huge, quoted], { intentDates: new Map([["alpha/AL-1", "2026-11-10"]]) })).toEqual(["AL-1", "AL-2"]);
  });

  it("equal score and tier break by created, then id number", () => {
    const later = { created: "2026-11-11T09:00:00Z" };
    const tasks = [task(10, later), task(9, later), task(11, { created: "2026-11-11T08:00:00Z" })];

    const scores = tasks.map((entry) => why(entry).score);

    expect(new Set(scores).size).toBe(1);
    expect(order(tasks)).toEqual(["AL-11", "AL-9", "AL-10"]);
  });

  it("a task with two open dependents outranks the same task with none", () => {
    const openTasks = [task(3, { dep: ["AL-2"] }), task(4, { dep: ["AL-2", "AL-9"] })];

    expect(order([task(1), task(2)], { openTasks })).toEqual(["AL-2", "AL-1"]);
    expect(why(task(2), { openTasks }).value.unblock).toBe(4);
  });

  it("an owner-unblock tag and each stalled run a task names add to its unblock value", () => {
    const stalledRuns = new Map([["alpha/AL-1", 2]]);

    expect(why(task(1, { tags: ["owner-unblock"] }), { stalledRuns }).value.unblock).toBe(5);
  });

  it("an unset estimate costs 3 points", () => {
    expect(why(task(1)).cost).toEqual({ estimate: 3, risk: 1 });
  });

  it("a security-kind task's cost carries the 1.5 risk factor", () => {
    expect(why(task(1, { tags: ["kind:security"] })).cost.risk).toBe(1.5);
    expect(why(task(1, { kind: "security", owner_steps: [{ kind: "release", note: "cut it" }] })).cost.risk).toBe(1.5);
  });

  it("a task with an owner step carries the 1.25 risk factor, and an empty list does not", () => {
    expect(why(task(1, { owner_steps: [{ kind: "release", note: "cut it" }] })).cost.risk).toBe(1.25);
    expect(why(task(1, { owner_steps: [] })).cost.risk).toBe(1);
  });

  it("upkeep weighs half of product, and age stops counting at its cap", () => {
    expect(why(task(1, { class: "upkeep", created: "2025-01-01" })).value).toEqual({ lane: 0.5, severity: 2, unblock: 0, age: 2 });
  });

  it("reads each direction tier from its source, and an old quote lifts nothing", () => {
    const quotedOn = (date: string) => ({ intentDates: new Map([["alpha/AL-1", date]]) });

    expect(why(task(1), {}, bet("selected")).direction).toEqual({ d: 3, source: "selected-bet" });
    expect(why(task(1), quotedOn("2026-10-28")).direction).toEqual({ d: 3, source: "owner-intent" });
    expect(why(task(1), quotedOn("2026-10-27")).direction).toEqual({ d: 0, source: "none" });
    expect(why(task(1, { tags: ["owner-ask-resolved"] }), {}, bet("proposed")).direction).toEqual({ d: 2, source: "owner-tag" });
    expect(why(task(1, { source: "owner", source_ref: "D12" })).direction).toEqual({ d: 2, source: "owner-filed" });
    expect(why(task(1), {}, bet("proposed")).direction).toEqual({ d: 1, source: "proposed-bet" });
  });

  it("explains a task as one line of its components", () => {
    expect(explainRank("AL-1", why(task(1, { severity: "medium", estimate: 5 }), { openTasks: [task(2, { dep: ["AL-1"] })] }))).toBe("AL-1 1.1 = (1.0×3 + 2 + 0.5) / (5×1.0) · D0");
  });
});

describe("lane slot allocation", () => {
  const lane = (name: string, weight: number, inFlight: number, waiting = 5) => ({ lane: name, weight, inFlight, waiting });

  it("lane slots go to the lane with the largest deficit first", () => {
    expect(allocateSlots([lane("a", 1, 3), lane("b", 1, 0), lane("c", 1, 1)], 3)).toEqual(["b", "b", "c"]);
  });

  it("one lane cannot take every slot while another has work, and can when the others are empty", () => {
    expect(allocateSlots([lane("a", 5, 0), lane("b", 0.1, 4)], 3)).toEqual(["a", "a", "b"]);
    expect(allocateSlots([lane("a", 5, 0), lane("b", 1, 0, 0)], 3)).toEqual(["a", "a", "a"]);
  });

  it("stops when no lane has work left", () => {
    expect(allocateSlots([lane("a", 1, 0, 1)], 3)).toEqual(["a"]);
  });
});
