import { describe, expect, it } from "vitest";
import { checkKnownGaps, readTaskStatuses } from "./known-gaps-check.mjs";

function check(gapIds, statuses) {
  const lines = [];
  const asked = [];
  const code = checkKnownGaps({
    gapIds,
    readStatuses: (ids) => {
      asked.push(ids);
      return new Map(Object.entries(statuses));
    },
    log: (line) => lines.push(line),
  });
  return { code, lines, asked };
}

const envelope = (tasks) => () => ({ status: 0, stdout: JSON.stringify({ ok: true, data: { tasks } }), stderr: "" });

describe("checkKnownGaps", () => {
  it("reports a done gap id and exits non-zero, leaving an open one out", () => {
    const { code, lines, asked } = check(["ZZ-1", "ZZ-2"], { "ZZ-1": "done", "ZZ-2": "open" });

    expect(code).toBe(1);
    expect(lines).toEqual(["done: ZZ-1 (remove its row from scripts/capabilities-data.json)"]);
    expect(asked).toEqual([["ZZ-1", "ZZ-2"]]);
  });

  it("exits zero when every gap id is open", () => {
    const { code, lines } = check(["ZZ-2"], { "ZZ-2": "open" });

    expect(code).toBe(0);
    expect(lines).toEqual(["no done task among 1 known gaps"]);
  });

  it("reports an id the store does not know as unknown", () => {
    const { code, lines } = check(["ZZ-9"], {});

    expect(code).toBe(0);
    expect(lines).toEqual(["unknown: ZZ-9 (the task store has no such id)", "no done task among 1 known gaps"]);
  });

  it("exits 2 with the reason when the statuses cannot be read", () => {
    const lines = [];
    const code = checkKnownGaps({
      gapIds: ["ZZ-1"],
      readStatuses: () => {
        throw new Error("store unreachable");
      },
      log: (line) => lines.push(line),
    });

    expect(code).toBe(2);
    expect(lines).toEqual(["known-gaps-check: store unreachable"]);
  });
});

describe("readTaskStatuses", () => {
  it("asks for every status of the named ids and maps id to status", () => {
    const calls = [];
    const run = (args) => {
      calls.push(args);
      return envelope([{ id: "ZZ-1", status: "done" }])();
    };

    const statuses = readTaskStatuses(["ZZ-1", "ZZ-2"], run);

    expect([...statuses]).toEqual([["ZZ-1", "done"]]);
    expect(calls).toEqual([["task", "list", "titan-platform", "--id", "ZZ-1,ZZ-2", "--status", "all", "--json"]]);
  });

  it("throws the CLI's stderr when the command fails", () => {
    const run = () => ({ status: 1, stdout: "", stderr: "no such initiative\n" });

    expect(() => readTaskStatuses(["ZZ-1"], run)).toThrow("active-work task list failed: no such initiative");
  });

  it("throws when the command cannot be started", () => {
    const run = () => ({ status: null, error: new Error("spawn active-work ENOENT") });

    expect(() => readTaskStatuses(["ZZ-1"], run)).toThrow("spawn active-work ENOENT");
  });
});
