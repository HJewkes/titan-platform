import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { lineSourceFromTexts } from "@titan-design/evidence";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REVIEW_PR_CHECKS } from "../review-pr/checks.js";
import { SuiteSpecSchema, UnitSpecSchema, type CheckSpec } from "../spec/index.js";
import type { CheckContext } from "./context.js";
import { evaluateChecks } from "./engine.js";
import type { CheckRecord } from "./metric.js";

const UNITS = fileURLToPath(new URL("../../units/", import.meta.url));
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));
const suites = readdirSync(UNITS).filter((unit) => existsSync(join(UNITS, unit, "suite.json")))
  .map((unit): [string, CheckSpec[]] => [unit, SuiteSpecSchema.parse(readJson(join(UNITS, unit, "suite.json"))).checks]);

/** Declared checks the engine does not evaluate yet; each is `reported`, so none gates a trial. */
const UNDONE = ["judge-cold-rubric", "judge-cold", "judge-items", "fix-proof"];

let workspace = "";
beforeAll(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "evals-declared-")));
});
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

/** Node runs a file named like its first argument, so `explainer stage ...` runs `./stage`; it reports every verdict the suites read. */
function installExplainer(pass: boolean): void {
  const named = suites.flatMap(([, checks]) => checks.flatMap((check) => (check.family === "deterministic" ? [check.params] : [])));
  const rows = named.flatMap(({ verdict, gate }) => {
    const [, stage, name] = /^(?:rows\[stage=([\w-]+)\]\.checkRows|checks)\[name=([\w-]+)\]$/.exec(String(verdict)) ?? [];
    return name === undefined ? [] : [{ stage, name, gate, pass }];
  });
  const checks = [...new Map(rows.filter((row) => row.stage === undefined).map((row) => [row.name, row])).values()];
  const stages = [...new Set(rows.flatMap((row) => row.stage ?? []))].map((stage) => ({ stage, checkRows: rows.filter((row) => row.stage === stage) }));
  for (const [file, printed] of [["stage", { checks }], ["run", { rows: stages }]] as const) {
    writeFileSync(join(workspace, file), `process.stdout.write(${JSON.stringify(JSON.stringify(printed))});`);
  }
}

function recordFor(checks: readonly CheckSpec[], output: string): CheckRecord {
  const usage = { usd: 0.1, tokensIn: 1, tokensOut: 1, tokensCacheRead: 1 };
  const attempts = checks.map(({ scope }) => ({ stepId: `${scope}body`, attempt: 1, ok: true, startedAt: "2027-01-01T00:00:00Z", endedAt: "2027-01-01T00:00:01Z", usage }));
  const calls = [{ stepId: "review", tool: "Read", isError: false, path: "/bundle/head/src/a.ts" }];
  return { outcome: "passed-run", output, attempts, calls, cost: usage, turns: 2, humanWaitMs: 0 };
}

const undecided = (checks: readonly CheckSpec[], record: CheckRecord, context: CheckContext) =>
  evaluateChecks(checks, record, context).filter((result) => result.status === "error").map((result) => result.id);

describe("checks the committed suites declare", () => {
  it.each(suites)("%s: every check but the undone ones is decided, and its verdicts follow the command's", (_unit, checks) => {
    const context = { workspace, bins: { explainer: process.execPath }, input: { inputs: { script: "a".repeat(64) } }, values: { runId: "run-1" } };
    const reported = checks.filter((check) => check.family === "deterministic" && !UNDONE.includes(check.id)).map((check) => check.id);
    const statuses = (pass: boolean) => {
      installExplainer(pass);
      return evaluateChecks(checks, recordFor(checks, ""), context).filter((result) => reported.includes(result.id)).map((result) => result.status);
    };

    expect(statuses(true)).toEqual(reported.map(() => "pass"));
    expect(statuses(false)).toEqual(reported.map(() => "fail"));
    expect(undecided(checks, recordFor(checks, ""), context)).toEqual(checks.map((check) => check.id).filter((id) => UNDONE.includes(id)));
  });

  it("review-pr: every check but fix-proof is decided", () => {
    const head = "a".repeat(40);
    const context: CheckContext = {
      outputSchema: UnitSpecSchema.parse(readJson(join(UNITS, "review-pr", "unit.json"))).output,
      input: { head },
      expected: { verdict: "MERGE" },
      sources: { "bundle.head": lineSourceFromTexts({ "src/a.ts": "const one = 1;\n" }) },
      fileSets: { "bundle.diff.paths": { roots: ["/bundle/head"], paths: ["src/a.ts"] } },
    };
    const json = JSON.stringify({ verdict: "MERGE", blocking: [] });

    expect(undecided(REVIEW_PR_CHECKS, recordFor(REVIEW_PR_CHECKS, json), context)).toEqual(["fix-proof"]);
    expect(undecided(REVIEW_PR_CHECKS, recordFor(REVIEW_PR_CHECKS, `Verdict: MERGE\nHead: ${head}`), context)).toEqual(["fix-proof"]);
  });

  it("no undone check gates a trial", () => {
    const undone = [...suites.flatMap(([, checks]) => checks), ...REVIEW_PR_CHECKS].filter((check) => UNDONE.includes(check.id));

    expect(undone.map((check) => [check.id, check.role]).sort()).toEqual([...UNDONE].sort().map((id) => [id, "reported"]));
  });
});
