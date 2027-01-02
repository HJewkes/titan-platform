import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lineSourceFromTexts } from "@titan-design/evidence";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DETERMINISTIC_CHECK_TYPES } from "../spec/check.js";
import type { CheckSpec } from "../spec/index.js";
import { readUnit } from "../test-fixtures.js";
import type { CheckContext } from "./context.js";
import { evaluateChecks } from "./engine.js";
import type { CheckRecord } from "./metric.js";

type CheckType = (typeof DETERMINISTIC_CHECK_TYPES)[number];

let workspace = "";
beforeAll(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "evals-checks-")));
  writeFileSync(join(workspace, "marker.txt"), "ready\n");
});
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

const sources = { head: lineSourceFromTexts({ "src/a.ts": "const one = 1;\nconst two = 2;\n" }) };
const calls = [
  { stepId: "review", tool: "Read", isError: false },
  { stepId: "review", tool: "Read", isError: false },
  { stepId: "review", tool: "Bash", isError: true },
];

function run(type: CheckType, params: Record<string, unknown>, record: Partial<CheckRecord> = {}, context: CheckContext = {}) {
  const check: CheckSpec = { id: "under-test", family: "deterministic", role: "required", scope: "trial", type, params };
  const [result] = evaluateChecks([check], { outcome: "passed-run", calls, ...record }, context);
  return result;
}

const json = (value: unknown): Partial<CheckRecord> => ({ output: JSON.stringify(value) });
const node = (script: string) => ({ argv: [process.execPath, "-e", script] });

describe("output.regex", () => {
  it("passes output the pattern matches and fails output it does not", () => {
    expect(run("output.regex", { pattern: "^verdict: merge$", flags: "im" }, { output: "Notes\nVerdict: MERGE" })).toMatchObject({ status: "pass" });
    expect(run("output.regex", { pattern: "^verdict: merge$" }, { output: "Notes\nVerdict: MERGE" })).toMatchObject({ status: "fail" });
  });

  it("fails a trial that produced no output", () => {
    expect(run("output.regex", { pattern: ".*" })).toMatchObject({ status: "fail", detail: "the trial produced no output" });
  });

  it("errors on a param it does not implement", () => {
    expect(run("output.regex", { pattern: ".", closingLine: "Head" }, { output: "x" })).toMatchObject({ status: "error" });
  });
});

describe("output.regex with a closing line", () => {
  const head = "a".repeat(40);
  const params = { closingLine: "Head", equals: "input.head" };
  const context = { input: { head } };
  const block = (sha: string) => `Verdict: FIX_FIRST\nPR: acme/widget#7\nHead: ${sha}`;

  it("passes output whose closing line names the case's value and fails another value or no line", () => {
    expect(run("output.regex", params, { output: `Findings.\n\n${block(head)}\nCloser: yes\n` }, context)).toMatchObject({ status: "pass" });
    expect(run("output.regex", params, { output: block("b".repeat(40)) }, context)).toMatchObject({ status: "fail" });
    expect(run("output.regex", params, { output: `Reviewed ${head}.` }, context)).toMatchObject({ status: "fail", detail: "the output has no closing Head line" });
    expect(run("output.regex", params, {}, context)).toMatchObject({ status: "fail" });
  });

  it("reads the last line of that name, and none inside a fence", () => {
    expect(run("output.regex", params, { output: `${block(head)}\n\n${block("b".repeat(40))}` }, context)).toMatchObject({ status: "fail" });
    expect(run("output.regex", params, { output: `\`\`\`\n${block(head)}\n\`\`\`` }, context)).toMatchObject({ status: "fail" });
  });

  it("errors when the case input has no such value", () => {
    expect(run("output.regex", params, { output: block(head) }, { input: {} })).toMatchObject({ status: "error" });
  });
});

describe("output.schema", () => {
  const context = () => ({ outputSchema: readUnit().output });
  const fromUnit = { from: "unit.output" };

  it("passes output of the unit's shape and fails a wrong type, a missing field and text that is not JSON", () => {
    expect(run("output.schema", fromUnit, json({ summary: "s", actionItems: ["a"] }), context())).toMatchObject({ status: "pass" });
    expect(run("output.schema", fromUnit, json({ summary: "s", actionItems: [1] }), context())).toMatchObject({ status: "fail" });
    expect(run("output.schema", fromUnit, json({ summary: "s" }), context())).toMatchObject({ status: "fail" });
    expect(run("output.schema", fromUnit, { output: "a summary" }, context())).toMatchObject({ status: "fail", detail: "the output is not JSON" });
  });

  it("errors when the context holds no unit schema", () => {
    expect(run("output.schema", fromUnit, json({}))).toMatchObject({ status: "error" });
  });

  it.each([
    ["a required field it does not declare", { type: "object", required: ["a"] }, {}],
    ["a constraint without a type", { minLength: 3 }, "a"],
    ["a keyword zod ignores", { type: "array", items: {}, uniqueItems: true }, [1, 1]],
    ["an array bound without items", { type: "array", minItems: 1 }, []],
    ["an ignored keyword in a nested schema", { type: "object", properties: { a: { type: "string", format: "nope" } } }, { a: "b" }],
  ])("errors on %s rather than passing output the schema rejects", (_name, schema, output) => {
    expect(run("output.schema", { schema }, json(output))).toMatchObject({ status: "error" });
  });
});

describe("label.equals", () => {
  const params = { output: "review.verdict", expected: "verdict" };
  const context = { expected: { verdict: "MERGE" } };

  it("passes the gold label and fails another label or a missing one", () => {
    expect(run("label.equals", params, json({ review: { verdict: "MERGE" } }), context)).toMatchObject({ status: "pass" });
    expect(run("label.equals", params, json({ review: { verdict: "FIX_FIRST" } }), context)).toMatchObject({ status: "fail" });
    expect(run("label.equals", params, json({ verdict: "MERGE" }), context)).toMatchObject({ status: "fail" });
  });

  it("errors when the case has no gold label, even if the output has none either", () => {
    expect(run("label.equals", params, json({}), { expected: {} })).toMatchObject({ status: "error" });
  });
});

describe("trace.tool_called", () => {
  it("passes a call count inside the bounds and fails one outside them", () => {
    expect(run("trace.tool_called", { tool: "Read" })).toMatchObject({ status: "pass" });
    expect(run("trace.tool_called", { tool: "Read", min: 2, max: 2 })).toMatchObject({ status: "pass" });
    expect(run("trace.tool_called", { tool: "Write" })).toMatchObject({ status: "fail" });
    expect(run("trace.tool_called", { tool: "Read", min: 3 })).toMatchObject({ status: "fail" });
    expect(run("trace.tool_called", { tool: "Read", max: 1 })).toMatchObject({ status: "fail" });
  });
});

describe("trace.tool_absent", () => {
  it("passes when no listed tool was called and fails when one was", () => {
    expect(run("trace.tool_absent", { tools: ["Write", "Edit"] })).toMatchObject({ status: "pass" });
    expect(run("trace.tool_absent", { tools: ["Write", "Read"] })).toMatchObject({ status: "fail", detail: "called Read" });
  });

  it("errors on an argument pattern for a tool that was called, because arguments are not recorded", () => {
    expect(run("trace.tool_absent", { tools: ["Bash(gh:*)"] })).toMatchObject({ status: "error" });
    expect(run("trace.tool_absent", { tools: ["Bash(gh:*)"] }, { calls: [] })).toMatchObject({ status: "pass" });
  });

  it("errors on a wildcard name and on a record without calls", () => {
    expect(run("trace.tool_absent", { tools: ["mcp__*"] })).toMatchObject({ status: "error" });
    expect(run("trace.tool_absent", { tools: ["Write"] }, { calls: undefined })).toMatchObject({ status: "error", detail: "tool calls not recorded" });
  });
});

describe("trace.file_read", () => {
  const params = { anyOf: "diff", min: 1 };
  const context = { workspace: "/trial", fileSets: { diff: { roots: ["/bundle/head", "/bundle/base"], paths: ["src/a.ts", "src/b.ts"] } } };
  const read = (path?: string, isError = false) => ({ stepId: "review", tool: "Read", isError, ...(path === undefined ? {} : { path }) });
  const reading = (...made: NonNullable<CheckRecord["calls"]>) => ({ calls: made });

  it("passes a read of a listed file under either root and fails reads of anything else", () => {
    expect(run("trace.file_read", params, reading(read("/bundle/head/src/a.ts")), context)).toMatchObject({ status: "pass" });
    expect(run("trace.file_read", params, reading(read("../bundle/base/src/b.ts")), context)).toMatchObject({ status: "pass" });
    expect(run("trace.file_read", params, reading(read("/bundle/head/src/c.ts"), read("/elsewhere/src/a.ts")), context)).toMatchObject({ status: "fail" });
    expect(run("trace.file_read", params, reading(read("/bundle/head/src/a.ts", true)), context)).toMatchObject({ status: "fail" });
    expect(run("trace.file_read", params, reading({ ...read("/bundle/head/src/a.ts"), tool: "Edit" }), context)).toMatchObject({ status: "fail" });
  });

  it("counts distinct files toward min", () => {
    const twice = [read("/bundle/head/src/a.ts"), read("/bundle/base/src/a.ts")];
    expect(run("trace.file_read", { ...params, min: 2 }, reading(...twice), context)).toMatchObject({ status: "fail" });
    expect(run("trace.file_read", { ...params, min: 2 }, reading(...twice, read("/bundle/head/src/b.ts")), context)).toMatchObject({ status: "pass" });
  });

  it("errors when a Bash call or a Read with no path may have opened the file", () => {
    expect(run("trace.file_read", params, reading({ stepId: "review", tool: "Bash", isError: false }), context)).toMatchObject({ status: "error" });
    expect(run("trace.file_read", params, reading(read()), context)).toMatchObject({ status: "error" });
  });

  it("errors on an unknown file set, one too small for min, and a record without calls", () => {
    expect(run("trace.file_read", { anyOf: "other" }, reading(), context)).toMatchObject({ status: "error" });
    expect(run("trace.file_read", { ...params, min: 3 }, reading(), context)).toMatchObject({ status: "error" });
    expect(run("trace.file_read", params, { calls: undefined }, context)).toMatchObject({ status: "error", detail: "tool calls not recorded" });
  });
});

describe("citation.verified", () => {
  const params = { findings: "blocking", at: "head" };
  const blocking = (...findings: unknown[]) => json({ blocking: findings });

  it("passes findings that resolve and fails a line past the end, a wrong quote and a missing line", () => {
    const good = { path: "src/a.ts", line: 2, quote: "const two = 2;" };
    expect(run("citation.verified", params, blocking(good, { path: "src/a.ts", line: 1 }), { sources })).toMatchObject({ status: "pass" });
    expect(run("citation.verified", params, blocking(good, { path: "src/a.ts", line: 9 }), { sources })).toMatchObject({ status: "fail" });
    expect(run("citation.verified", params, blocking({ ...good, line: 1 }), { sources })).toMatchObject({ status: "fail" });
    expect(run("citation.verified", params, blocking({ path: "src/a.ts" }), { sources })).toMatchObject({ status: "fail" });
  });

  it("reads path:line references from plain text when no findings field is named", () => {
    expect(run("citation.verified", { at: "head" }, { output: "See src/a.ts:1-2." }, { sources })).toMatchObject({ status: "pass" });
    expect(run("citation.verified", { at: "head" }, { output: "See src/gone.ts:1." }, { sources })).toMatchObject({ status: "fail" });
    expect(run("citation.verified", { at: "head", min: 1 }, { output: "Nothing cited." }, { sources })).toMatchObject({ status: "fail" });
  });

  it("fails output without the findings field and errors on an unknown source", () => {
    expect(run("citation.verified", params, json({}), { sources })).toMatchObject({ status: "fail" });
    expect(run("citation.verified", { ...params, at: "base" }, blocking(), { sources })).toMatchObject({ status: "error" });
  });
});

describe("command", () => {
  it("passes a command that exits 0 in the trial workspace and fails one that exits 1", () => {
    expect(run("command", node("require('fs').accessSync('marker.txt')"), {}, { workspace })).toMatchObject({ status: "pass" });
    const failed = run("command", node("console.error('lint broke'); process.exit(1)"), {}, { workspace });
    expect(failed).toMatchObject({ status: "fail", detail: expect.stringContaining("exited 1: lint broke") });
  });

  it("passes arguments without a shell and hides the caller's environment", () => {
    process.env.EVALS_CHECK_SECRET = "leak";
    try {
      const script = "process.exit(process.argv[1] === '$HOME;x' && process.env.EVALS_CHECK_SECRET === undefined ? 0 : 1)";
      expect(run("command", { argv: [process.execPath, "-e", script, "$HOME;x"] }, {}, { workspace })).toMatchObject({ status: "pass" });
    } finally {
      delete process.env.EVALS_CHECK_SECRET;
    }
  });

  it("sends SIGKILL after the grace period to a command that traps SIGTERM", () => {
    // Bounded, so the test ends even if nothing kills the command.
    const script = "trap 'echo trapped > trapped.txt' TERM; i=0; while [ $i -lt 60 ]; do sleep 0.1; i=$((i+1)); done; echo done > survived.txt";

    const result = run("command", { argv: ["/bin/sh", "-c", script], timeoutMs: 500 }, {}, { workspace });

    expect(result).toMatchObject({ status: "error", detail: "/bin/sh timed out after 500ms" });
    expect(existsSync(join(workspace, "trapped.txt"))).toBe(true);
    expect(existsSync(join(workspace, "survived.txt"))).toBe(false);
  }, 15_000);

  it("errors when there is no workspace, the program is missing, or a param is not implemented", () => {
    expect(run("command", node(""))).toMatchObject({ status: "error" });
    expect(run("command", { argv: ["no-such-program-here"] }, {}, { workspace })).toMatchObject({ status: "error" });
    expect(run("command", { ...node(""), verdict: "stdout" }, {}, { workspace })).toMatchObject({ status: "error" });
  });
});

it("an unimplemented declared type errors, never passes", () => {
  const implemented = new Set<CheckType>(["output.regex", "output.schema", "label.equals", "trace.tool_called", "trace.tool_absent", "trace.file_read", "citation.verified", "command"]);
  const unimplemented = DETERMINISTIC_CHECK_TYPES.filter((type) => !implemented.has(type));

  const results = unimplemented.map((type) => run(type, {}, { output: "{}" }, { workspace, sources, expected: {} }));

  expect(unimplemented).toHaveLength(11);
  expect(results.map((result) => [result?.status, result?.detail])).toEqual(unimplemented.map((type) => ["error", `${type} is not implemented in E4`]));
});
