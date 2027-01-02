import type { LineSource } from "@titan-design/evidence";
import type { CheckVerdict } from "./metric.js";

/** Files a check names as a group, such as the files a diff changed. */
export interface FileSet {
  /** Absolute directories a file may be read from, such as a bundle's head and base trees. */
  roots: readonly string[];
  /** Paths relative to each root. */
  paths: readonly string[];
}

/** What a check may read besides the record; a check whose input is missing here errors. */
export interface CheckContext {
  /** The unit's `output` JSON Schema. */
  outputSchema?: Record<string, unknown>;
  /** The case's `input`, which a check reads at a path such as `input.head`. */
  input?: unknown;
  /** The case's gold labels. */
  expected?: unknown;
  /** The trial's working directory, where `command` runs. */
  workspace?: string;
  /** File text that citations are checked against, keyed by the name a check gives in `at`. */
  sources?: Readonly<Record<string, LineSource>>;
  /** File groups keyed by the name a check gives in `anyOf`, such as `bundle.diff.paths`. */
  fileSets?: Readonly<Record<string, FileSet>>;
  /** The program a `command` check's first word stands for; a name not listed is looked up on the minimal `PATH`. */
  bins?: Readonly<Record<string, string>>;
  /** What a `command` argument such as `{runId}` stands for. */
  values?: Readonly<Record<string, string>>;
}

export const DETAIL_CHARS = 300;

export const verdict = (passed: boolean, detail: string): CheckVerdict => ({ status: passed ? "pass" : "fail", detail });

export const clip = (text: string): string => text.slice(0, DETAIL_CHARS);

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The value at a dotted path such as `verdict` or `review.verdict`. */
export function valueAt(root: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => {
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return undefined;
    return Reflect.get(value, key);
  }, root);
}
