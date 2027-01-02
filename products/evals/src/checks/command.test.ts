import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CheckSpec } from "../spec/index.js";
import type { CheckContext } from "./context.js";
import { evaluateChecks } from "./engine.js";

let workspace = "";
beforeEach(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "evals-command-")));
});
afterEach(() => rmSync(workspace, { recursive: true, force: true }));

/** Prints `printed`, logs its arguments to runs.log and exits with `code`, as a stage CLI would. */
function program(printed: unknown, code = 0): string {
  const path = join(workspace, "program.cjs");
  writeFileSync(path, `
    require("node:fs").appendFileSync("runs.log", JSON.stringify(process.argv.slice(2)) + "\\n");
    process.stdout.write(${JSON.stringify(typeof printed === "string" ? printed : JSON.stringify(printed))});
    process.exitCode = ${code};
  `);
  return path;
}

const runs = (): unknown[] => readFileSync(join(workspace, "runs.log"), "utf8").trim().split("\n").map((line) => JSON.parse(line));

const check = (params: Record<string, unknown>, scope = "trial"): CheckSpec => ({ id: "under-test", family: "deterministic", role: "required", scope, type: "command", params });
const evaluate = (checks: CheckSpec[], context: CheckContext = {}) => evaluateChecks(checks, { outcome: "passed-run" }, { workspace, bins: { stage: process.execPath }, ...context });
const evaluateOne = (params: Record<string, unknown>, context?: CheckContext) => evaluate([check(params)], context)[0];

const l0 = "checks[name=l0]";
const stageRecord = (pass: boolean) => ({ checks: [{ name: "l0", gate: true, pass, detail: "3 rules" }, { name: "pace", gate: false, pass: !pass }] });

describe("command verdict", () => {
  it("passes or fails on the named verdict, whatever the exit code", () => {
    expect(evaluateOne({ argv: ["stage", program(stageRecord(true), 1)], verdict: l0, gate: true })).toMatchObject({ status: "pass", detail: `${l0} passed: 3 rules` });
    expect(evaluateOne({ argv: ["stage", program(stageRecord(false), 0)], verdict: l0, gate: true })).toMatchObject({ status: "fail", detail: `${l0} failed: 3 rules` });
  });

  it("reads a verdict nested under a selected row", () => {
    const report = (pass: boolean) => ({ rows: [{ stage: "script", checkRows: [{ name: "l0", pass: !pass }] }, { stage: "eval", checkRows: [{ name: "l0", pass }] }] });
    const verdict = "rows[stage=eval].checkRows[name=l0]";

    expect(evaluateOne({ argv: ["stage", program(report(true))], verdict })).toMatchObject({ status: "pass" });
    expect(evaluateOne({ argv: ["stage", program(report(false))], verdict })).toMatchObject({ status: "fail" });
  });

  it.each([
    ["the verdict is missing", { checks: [] }],
    ["two rows share the name", { checks: [{ name: "l0", pass: true, gate: true }, { name: "l0", pass: true, gate: true }] }],
    ["pass is not a boolean", { checks: [{ name: "l0", pass: "yes", gate: true }] }],
    ["the command reports it as no gate", { checks: [{ name: "l0", pass: true }] }],
    ["the command prints no JSON", "stage: crashed"],
  ])("errors when %s", (_name, printed) => {
    expect(evaluateOne({ argv: ["stage", program(printed)], verdict: l0, gate: true })).toMatchObject({ status: "error" });
  });

  it("runs one command once for every verdict read from it", () => {
    const argv = ["stage", program(stageRecord(true))];

    const results = evaluate([check({ argv, verdict: l0 }), check({ argv, verdict: "checks[name=pace]" })]);

    expect(results.map((result) => result.status)).toEqual(["pass", "fail"]);
    expect(runs()).toHaveLength(1);
  });

  it("does not need its scope to be recorded, because it reads its own output", () => {
    expect(evaluate([check({ argv: ["stage", program(stageRecord(true))], verdict: l0 }, "script/")])[0]).toMatchObject({ status: "pass" });
  });

  it("refuses to run a judge", () => {
    const path = program(stageRecord(true));

    expect(evaluateOne({ argv: ["stage", path], verdict: l0, judge: true })).toMatchObject({ status: "error", detail: "a command that runs a judge is not implemented in E4" });
    expect(() => runs()).toThrow(/ENOENT/);
  });
});

describe("command arguments", () => {
  it("passes the case's artifacts as --in and fills placeholders", () => {
    const params = { argv: ["stage", program(stageRecord(true)), "report", "{runId}"], in: "input.inputs", verdict: l0 };

    const result = evaluateOne(params, { input: { inputs: { draft: "abc", spine: "def" } }, values: { runId: "run-1" } });

    expect(result).toMatchObject({ status: "pass" });
    expect(runs()).toEqual([["report", "run-1", "--in", "draft=abc", "--in", "spine=def"]]);
  });

  it("errors when the case has no artifacts or a placeholder has no value", () => {
    const path = program(stageRecord(true));
    expect(evaluateOne({ argv: ["stage", path], in: "input.inputs", verdict: l0 }, { input: {} })).toMatchObject({ status: "error" });
    expect(evaluateOne({ argv: ["stage", path, "{runId}"], verdict: l0 })).toMatchObject({ status: "error", detail: "no value was given for {runId}" });
  });
});
