import { normalizeRelative } from "./paths.js";
import { readVitestReport, type FileRun, type TestRun } from "./report.js";

export const TEST_CLASSES = ["reproduces", "passes-on-base", "new-api", "fails-on-head", "not-run"] as const;
export type TestClass = (typeof TEST_CLASSES)[number];

/** `refused` is never classified: fix-proof-run.sh prints it for a base that is not the default branch, and it ran nothing. */
export const FIX_PROOF_VERDICTS = ["reproduced", "unproven", "vacuous", "no-tests", "error", "refused"] as const;
export type FixProofVerdict = (typeof FIX_PROOF_VERDICTS)[number];
/** @deprecated Use `FIX_PROOF_VERDICTS`; other packages export their own `VERDICTS`. */
export const VERDICTS = FIX_PROOF_VERDICTS;
/** @deprecated Use `FixProofVerdict`; other packages export their own `Verdict`. */
export type Verdict = FixProofVerdict;

export type FileState = "ran" | "load-error" | "hook-error" | "not-collected";

export interface ReportRun {
  /** Absolute directory the report's file paths are relative to. */
  root: string;
  /** Parsed JSON from vitest's `--reporter=json --outputFile`. */
  report: unknown;
}

export interface ClassifyInput {
  /** The plan's test paths, the only files whose results count. */
  selected: readonly string[];
  base: ReportRun;
  head: ReportRun;
}

export interface TestOutcome {
  file: string;
  name: string;
  class: TestClass;
}

export interface FileOutcome {
  file: string;
  base: FileState;
  head: FileState;
}

export interface Classification {
  verdict: FixProofVerdict;
  tests: TestOutcome[];
  files: FileOutcome[];
  error?: string;
}

const NEW_API_FAILURES = [
  /is not a function/,
  /is not a constructor/,
  /Cannot find module/,
  /does not provide an export/,
  /Failed to load url/,
];

/** A failure that says the code under test is missing or reshaped, not that it computed the wrong answer. */
export function isNewApiFailure(message: string): boolean {
  return NEW_API_FAILURES.some((pattern) => pattern.test(message));
}

function classifyTest(key: string, head: TestRun, baseFile: FileRun | undefined): TestClass {
  if (head.status === "failed") return "fails-on-head";
  if (head.status !== "passed" || baseFile === undefined) return "not-run";
  if (baseFile.loadError) return "new-api";
  const base = baseFile.tests.get(key);
  if (base?.status === "passed") return "passes-on-base";
  if (base?.status !== "failed") return "not-run";
  return base.failures.some(isNewApiFailure) ? "new-api" : "reproduces";
}

// A test head declines to run claims nothing, so it is left out, unless base passed it: that skip removes a check.
function declinedAtHead(key: string, head: TestRun, baseFile: FileRun | undefined): boolean {
  return head.status === "skipped" && baseFile?.tests.get(key)?.status !== "passed";
}

function headOutcomes(file: string, head: FileRun | undefined, baseFile: FileRun | undefined): TestOutcome[] {
  return [...(head?.tests ?? new Map<string, TestRun>())]
    .filter(([key, test]) => !declinedAtHead(key, test, baseFile))
    .map(([key, test]) => ({ file, name: test.name, class: classifyTest(key, test, baseFile) }));
}

function fileState(file: FileRun | undefined): FileState {
  if (file === undefined) return "not-collected";
  if (file.hookError) return "hook-error";
  return file.loadError ? "load-error" : "ran";
}

function errorResult(error: string): Classification {
  return { verdict: "error", tests: [], files: [], error };
}

function verdictOf(tests: TestOutcome[]): FixProofVerdict {
  if (tests.some((test) => test.class === "reproduces")) return "reproduced";
  if (tests.some((test) => test.class === "new-api")) return "unproven";
  return "vacuous";
}

function outcomes(selected: string[], base: Map<string, FileRun>, head: Map<string, FileRun>): Classification {
  const files = selected.map((file) => ({ file, base: fileState(base.get(file)), head: fileState(head.get(file)) }));
  const tests = selected.flatMap((file) => headOutcomes(file, head.get(file), base.get(file)));
  const missingOn = (side: "base" | "head") => files.every((file) => file[side] === "not-collected");
  if (missingOn("head")) return { verdict: "error", tests, files, error: "no selected file in the head report" };
  if (files.some((file) => file.head !== "ran")) {
    return { verdict: "error", tests, files, error: "a selected file is missing or failed to load in the head report" };
  }
  if (missingOn("base")) return { verdict: "error", tests, files, error: "no selected file in the base report" };
  if (files.some((file) => file.base === "hook-error")) {
    return { verdict: "error", tests, files, error: "base: a hook failed and skipped every test in a selected file (missing browser or setup?)" };
  }
  return { verdict: verdictOf(tests), tests, files };
}

/** Compares base and head vitest reports for the selected test files; anything missing or malformed classifies away from `reproduced`. */
export function classifyReports(input: ClassifyInput): Classification {
  if (input.selected.length === 0) return { verdict: "no-tests", tests: [], files: [] };
  const selected = input.selected.map(normalizeRelative);
  if (selected.some((path) => path === null)) return errorResult("unsafe selected path");
  const paths = [...new Set(selected.filter((path): path is string => path !== null))].sort();
  const pathSet = new Set(paths);
  const base = readVitestReport(input.base.report, input.base.root, pathSet);
  if (!base.ok) return errorResult(`base: ${base.error}`);
  const head = readVitestReport(input.head.report, input.head.root, pathSet);
  if (!head.ok) return errorResult(`head: ${head.error}`);
  return outcomes(paths, base.files, head.files);
}
