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

const ok = (data) => ({ status: 0, stdout: JSON.stringify({ ok: true, data }), stderr: "" });
const refused = (status, error) => ({ status, stdout: JSON.stringify({ ok: false, error, code: status }), stderr: "" });
const notFound = (id) => refused(66, `task ${id} not found in titan-platform`);

// `task list` answers with the live tasks only; `task show` also finds the ones moved to tasks/archive/.
function store({ listed = [], shown = {} }) {
  const calls = [];
  const run = (args) => {
    calls.push(args);
    if (args[1] === "list") return ok({ tasks: listed });
    const id = args[3];
    return shown[id] ?? notFound(id);
  };
  return { run, calls };
}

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
    const { run, calls } = store({ listed: [{ id: "ZZ-1", status: "done" }] });

    const statuses = readTaskStatuses(["ZZ-1"], run);

    expect([...statuses]).toEqual([["ZZ-1", "done"]]);
    expect(calls).toEqual([["task", "list", "titan-platform", "--id", "ZZ-1", "--status", "all", "--json"]]);
  });

  it("reports an archived done task the list omits as done", () => {
    const { run, calls } = store({ shown: { "ZZ-3": ok({ id: "ZZ-3", status: "done", archived: true }) } });
    const lines = [];

    const code = checkKnownGaps({ gapIds: ["ZZ-3"], readStatuses: (ids) => readTaskStatuses(ids, run), log: (line) => lines.push(line) });

    expect(code).toBe(1);
    expect(lines).toEqual(["done: ZZ-3 (remove its row from scripts/capabilities-data.json)"]);
    expect(calls[1]).toEqual(["task", "show", "titan-platform", "ZZ-3", "--json"]);
  });

  it("leaves out an id that neither the list nor the archive holds", () => {
    const { run } = store({});

    expect([...readTaskStatuses(["ZZ-9"], run)]).toEqual([]);
  });

  it("leaves out an id filed in another initiative", () => {
    const hint = "task ZZ-9 not found in titan-platform; filed in other (task show other ZZ-9)";
    const { run } = store({ shown: { "ZZ-9": refused(66, hint) } });

    expect([...readTaskStatuses(["ZZ-9"], run)]).toEqual([]);
  });

  it("throws when the lookup fails for a reason other than a missing task", () => {
    const { run } = store({ shown: { "ZZ-9": refused(66, "Initiative not found: titan-platform") } });

    expect(() => readTaskStatuses(["ZZ-9"], run)).toThrow("active-work task show failed: Initiative not found: titan-platform");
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
