import { describe, expect, it } from "vitest";
import { classifyReports, type ClassifyInput } from "./classify.js";
import { FIX_PROOF_VERDICTS, VERDICTS } from "./index.js";
import { provedByMutants, toResult } from "./result-line.js";

const ROOT = "/work/repo";

interface FakeTest {
  name: string;
  status: "passed" | "failed" | "skipped" | "todo" | "pending";
  failure?: string;
}

function fileResult(path: string, tests: FakeTest[], status = "passed", root = ROOT) {
  return {
    name: `${root}/${path}`,
    status,
    message: "",
    assertionResults: tests.map((test) => ({
      ancestorTitles: [],
      title: test.name,
      fullName: test.name,
      status: test.status,
      failureMessages: test.failure === undefined ? [] : [test.failure],
    })),
  };
}

const report = (...files: unknown[]) => ({ numTotalTests: 0, success: true, testResults: files });
const loadError = (path: string, message: string) => ({ ...fileResult(path, [], "failed"), message });

function input(selected: string[], base: unknown, head: unknown): ClassifyInput {
  return { selected, base: { root: ROOT, report: base }, head: { root: ROOT, report: head } };
}

const passing = (name: string): FakeTest => ({ name, status: "passed" });
const failing = (name: string, failure = "AssertionError: expected 2 to be 3"): FakeTest => ({ name, status: "failed", failure });

describe("FIX_PROOF_VERDICTS", () => {
  it("is exported beside the deprecated VERDICTS alias, which is the same list", () => {
    expect(FIX_PROOF_VERDICTS).toEqual(["reproduced", "unproven", "vacuous", "no-tests", "error", "refused"]);
    expect(VERDICTS).toBe(FIX_PROOF_VERDICTS);
  });
});

describe("classifyReports", () => {
  it("counts a test that fails on base and passes on head as a reproduction", () => {
    const result = classifyReports(
      input(["src/a.test.ts"], report(fileResult("src/a.test.ts", [failing("parses"), passing("other")])), report(fileResult("src/a.test.ts", [passing("parses"), passing("other")]))),
    );

    expect(result.verdict).toBe("reproduced");
    expect(result.tests).toEqual([
      { file: "src/a.test.ts", name: "parses", class: "reproduces" },
      { file: "src/a.test.ts", name: "other", class: "passes-on-base" },
    ]);
  });

  it("counts a base timeout as a reproduction", () => {
    const result = classifyReports(
      input(["a.test.ts"], report(fileResult("a.test.ts", [failing("hangs", "Error: Test timed out in 30000ms.")])), report(fileResult("a.test.ts", [passing("hangs")]))),
    );

    expect(result.verdict).toBe("reproduced");
  });

  it("does not count a test that fails on both base and head", () => {
    const result = classifyReports(
      input(["a.test.ts"], report(fileResult("a.test.ts", [failing("flaky")])), report(fileResult("a.test.ts", [failing("flaky")]))),
    );

    expect(result.tests).toEqual([{ file: "a.test.ts", name: "flaky", class: "fails-on-head" }]);
    expect(result.verdict).toBe("vacuous");
  });

  it("gives vacuous when every test passes on base", () => {
    const result = classifyReports(input(["a.test.ts"], report(fileResult("a.test.ts", [passing("t")])), report(fileResult("a.test.ts", [passing("t")]))));

    expect(result.verdict).toBe("vacuous");
  });

  it.each([
    "TypeError: fixBug is not a function",
    "TypeError: Parser is not a constructor",
    "Error: Cannot find module './fix.js'",
    "SyntaxError: The requested module './a.js' does not provide an export named 'fix'",
  ])("treats a base failure '%s' as new API, never as proof", (failure) => {
    const result = classifyReports(input(["a.test.ts"], report(fileResult("a.test.ts", [failing("t", failure)])), report(fileResult("a.test.ts", [passing("t")]))));

    expect(result.tests[0]?.class).toBe("new-api");
    expect(result.verdict).toBe("unproven");
  });

  it("treats a base suite load error as new API", () => {
    const result = classifyReports(
      input(["a.test.ts"], report(loadError("a.test.ts", "Failed to load url ./fix.js")), report(fileResult("a.test.ts", [passing("t")]))),
    );

    expect(result.files).toEqual([{ file: "a.test.ts", base: "load-error", head: "ran" }]);
    expect(result.verdict).toBe("unproven");
  });

  it("ignores a report result whose file only contains the selected path", () => {
    const base = report(fileResult("src/a.test.ts", [passing("t")]), fileResult("src/data.test.ts", [failing("t")]), fileResult("lib/src/a.test.ts", [failing("t")]));
    const head = report(fileResult("src/a.test.ts", [passing("t")]), fileResult("src/data.test.ts", [passing("t")]), fileResult("lib/src/a.test.ts", [passing("t")]));

    const result = classifyReports(input(["src/a.test.ts"], base, head));

    expect(result.tests).toEqual([{ file: "src/a.test.ts", name: "t", class: "passes-on-base" }]);
    expect(result.verdict).toBe("vacuous");
  });

  it("does not credit a reproducing file whose name merely ends with the selected path", () => {
    const base = report(fileResult("src/data.test.ts", [failing("t")]));
    const head = report(fileResult("src/data.test.ts", [passing("t")]));

    const result = classifyReports(input(["a.test.ts"], base, head));

    expect(result.verdict).toBe("error");
    expect(result.files).toEqual([{ file: "a.test.ts", base: "not-collected", head: "not-collected" }]);
  });

  it("ignores results from outside the report root", () => {
    const base = report(fileResult("a.test.ts", [failing("t")], "failed", "/elsewhere"));
    const head = report(fileResult("a.test.ts", [passing("t")]), fileResult("a.test.ts", [passing("t")], "passed", "/elsewhere"));

    const result = classifyReports(input(["a.test.ts"], base, head));

    expect(result.verdict).toBe("error");
    expect(result.files).toEqual([{ file: "a.test.ts", base: "not-collected", head: "ran" }]);
  });

  it("gives error when no selected file appears in the head report", () => {
    const result = classifyReports(input(["a.test.ts"], report(fileResult("a.test.ts", [failing("t")])), report()));

    expect(result.verdict).toBe("error");
  });

  it("gives error when one selected file reproduces and another is not collected at head", () => {
    const base = report(fileResult("a.test.ts", [failing("t")]), fileResult("b.test.ts", [failing("u")]));
    const head = report(fileResult("a.test.ts", [passing("t")]));

    const result = classifyReports(input(["a.test.ts", "b.test.ts"], base, head));

    expect(result.verdict).toBe("error");
    expect(result.files).toContainEqual({ file: "b.test.ts", base: "ran", head: "not-collected" });
  });

  it("gives error when one selected file reproduces and another fails to load at head", () => {
    const base = report(fileResult("a.test.ts", [failing("t")]), fileResult("b.test.ts", [failing("u")]));
    const head = report(fileResult("a.test.ts", [passing("t")]), loadError("b.test.ts", "SyntaxError: bad"));

    const result = classifyReports(input(["a.test.ts", "b.test.ts"], base, head));

    expect(result.verdict).toBe("error");
    expect(result.files).toContainEqual({ file: "b.test.ts", base: "ran", head: "load-error" });
  });

  it("marks a head test missing from base as not run", () => {
    const result = classifyReports(input(["a.test.ts"], report(fileResult("a.test.ts", [failing("other")])), report(fileResult("a.test.ts", [passing("t")]))));

    expect(result.tests[0]?.class).toBe("not-run");
    expect(result.verdict).toBe("vacuous");
  });

  it("pairs duplicate test names by occurrence", () => {
    const result = classifyReports(
      input(["a.test.ts"], report(fileResult("a.test.ts", [passing("dup"), failing("dup")])), report(fileResult("a.test.ts", [passing("dup"), passing("dup")]))),
    );

    expect(result.tests.map((test) => test.class)).toEqual(["passes-on-base", "reproduces"]);
  });

  it("gives no-tests when nothing was selected", () => {
    expect(classifyReports(input([], report(), report())).verdict).toBe("no-tests");
  });

  it.each([
    ["a non-object report", null, report()],
    ["a report without testResults", report(), { success: true }],
    ["a report listing one file twice", report(fileResult("a.test.ts", [failing("t")]), fileResult("./a.test.ts", [failing("t")])), report(fileResult("a.test.ts", [passing("t")]))],
  ])("gives error for %s", (_label, base, head) => {
    expect(classifyReports(input(["a.test.ts"], base, head)).verdict).toBe("error");
  });

  it("gives error for an unsafe selected path", () => {
    expect(classifyReports(input(["../a.test.ts"], report(), report())).verdict).toBe("error");
  });

  it("reports an error, not a vacuous run, when a base hook failure skipped every test in a file", () => {
    const hookFailed = fileResult("a.test.ts", [{ name: "opens", status: "skipped" }, { name: "closes", status: "skipped" }], "failed");
    const result = classifyReports(input(["a.test.ts"], report(hookFailed), report(fileResult("a.test.ts", [passing("opens"), passing("closes")]))));

    expect(result.verdict).toBe("error");
    expect(result.error).toMatch(/base: .*hook/);
    expect(result.files).toEqual([{ file: "a.test.ts", base: "hook-error", head: "ran" }]);
  });

  it("still calls a file with deliberately skipped tests vacuous", () => {
    const skipped = fileResult("a.test.ts", [{ name: "later", status: "skipped" }]);
    const result = classifyReports(input(["a.test.ts"], report(skipped), report(fileResult("a.test.ts", [passing("later")]))));

    expect(result.verdict).toBe("vacuous");
  });
});

describe("mutant proof over tests head declines to run", () => {
  const FILE = "src/guard.test.ts";
  const skipped = (name: string): FakeTest => ({ name, status: "skipped" });
  const todo = (name: string): FakeTest => ({ name, status: "todo" });
  const pending = (name: string): FakeTest => ({ name, status: "pending" });

  function proved(base: FakeTest[], head: FakeTest[], headStatus = "passed") {
    const classification = classifyReports(input([FILE], report(fileResult(FILE, base)), report(fileResult(FILE, head, headStatus))));
    const plan = { tests: [FILE], carried: [], deletedTests: [], overlayRemovals: [], mutations: [], source: [], config: { tests: ["**/*.test.ts"], carry: [], runtime: [] }, configEdited: false };
    const result = toResult({ head: "a".repeat(40), mergeBase: "b".repeat(40), plan, classification });
    const mutants = { verdict: "killed" as const, results: [{ spec: "src/guard.test.mutations.json", name: "drop the bound", outcome: "killed" as const }], uncovered: [] };
    return { counts: result.counts, proved: provedByMutants({ ...result, mutants }) };
  }

  it("proves a test-only diff whose head skips and todos tests on purpose once its mutants are killed", () => {
    const outcome = proved([passing("guards"), skipped("runs under zsh")], [passing("guards"), skipped("runs under zsh"), skipped("resolves a case variant"), todo("globoff")]);

    expect(outcome.counts).toMatchObject({ "passes-on-base": 1, "not-run": 0 });
    expect(outcome.proved).toBe(true);
  });

  it.each([
    ["a test passes at head but is missing at base", [passing("guards")], [passing("guards"), passing("new case")], "passed"],
    ["base reports a test as neither run nor skipped", [passing("guards"), pending("queued")], [passing("guards"), passing("queued")], "passed"],
    ["a test fails at head", [passing("guards"), passing("bound")], [passing("guards"), failing("bound")], "failed"],
    ["head skips a test base passed", [passing("guards"), passing("bound")], [passing("guards"), skipped("bound")], "passed"],
    ["head skips a test inside a failed file", [passing("guards")], [passing("guards"), skipped("after hook")], "failed"],
  ])("does not prove killed mutants when %s", (_label, base, head, headStatus) => {
    expect(proved(base, head, headStatus).proved).toBe(false);
  });
});
