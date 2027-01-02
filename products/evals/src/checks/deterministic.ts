import { isDeepStrictEqual } from "node:util";
import { execSafe, minimalEnv } from "@titan-design/agent-dispatch";
import { citationHolds, citationsIn, verifyCitation, type LineSource } from "@titan-design/evidence";
import { z } from "zod";
import type { CheckSpec } from "../spec/index.js";
import type { CheckRecord, CheckVerdict } from "./metric.js";

/** What a check may read besides the record; a check whose input is missing here errors. */
export interface CheckContext {
  /** The unit's `output` JSON Schema. */
  outputSchema?: Record<string, unknown>;
  /** The case's gold labels. */
  expected?: unknown;
  /** The trial's working directory, where `command` runs. */
  workspace?: string;
  /** File text that citations are checked against, keyed by the name a check gives in `at`. */
  sources?: Readonly<Record<string, LineSource>>;
}

type DeterministicCheck = Extract<CheckSpec, { family: "deterministic" }>;
type Evaluator = (params: unknown, record: CheckRecord, context: CheckContext) => CheckVerdict;

const COMMAND_TIMEOUT_MS = 300_000;
const DETAIL_CHARS = 300;

/** Strict, so a param this engine does not implement is an error and never silently ignored. */
const SchemaParams = z.union([z.strictObject({ from: z.literal("unit.output") }), z.strictObject({ schema: z.record(z.string(), z.unknown()) })]);
const RegexParams = z.strictObject({ pattern: z.string().min(1), flags: z.string().optional() });
const LabelParams = z.strictObject({ output: z.string().min(1), expected: z.string().min(1) });
const CommandParams = z.strictObject({ argv: z.tuple([z.string().min(1)], z.string()), timeoutMs: z.number().int().positive().optional() });
const CitationParams = z.strictObject({ at: z.string().min(1), findings: z.string().min(1).optional(), min: z.number().int().nonnegative().default(0) });
const TOOL_NAME = z.string().regex(/^[\w-]+$/, "a tool must be an exact name; the record holds no call arguments to match");
const TOOL_RULE = z.string().regex(/^[\w-]+(?:\(.+\))?$/, "a tool must be an exact name or Name(pattern)");
const CalledParams = z.strictObject({ tool: TOOL_NAME, min: z.number().int().nonnegative().default(1), max: z.number().int().nonnegative().optional() });
const AbsentParams = z.strictObject({ tools: z.array(TOOL_RULE).min(1) });
const FindingSchema = z.object({
  path: z.string().min(1),
  line: z.number().optional(),
  lineStart: z.number().optional(),
  lineEnd: z.number().optional(),
  quote: z.string().optional(),
});

const EVALUATORS: Partial<Record<DeterministicCheck["type"], Evaluator>> = {
  "output.regex": outputRegex,
  "output.schema": outputSchema,
  "label.equals": labelEquals,
  "trace.tool_called": toolCalled,
  "trace.tool_absent": toolAbsent,
  "citation.verified": citationVerified,
  command,
};

const READS_OUTPUT: ReadonlySet<DeterministicCheck["type"]> = new Set(["output.regex", "output.schema", "label.equals", "citation.verified"]);

export function evaluateDeterministic(check: DeterministicCheck, record: CheckRecord, context: CheckContext): CheckVerdict {
  const evaluate = EVALUATORS[check.type];
  if (!evaluate) throw new Error(`${check.type} is not implemented in E4`);
  if (READS_OUTPUT.has(check.type) && check.scope !== "trial") throw new Error(`the record holds only the trial's output, not the output of ${check.scope}`);
  return evaluate(check.params, record, context);
}

const verdict = (passed: boolean, detail: string): CheckVerdict => ({ status: passed ? "pass" : "fail", detail });
const NO_OUTPUT = verdict(false, "the trial produced no output");
const NOT_JSON = verdict(false, "the output is not JSON");

function outputRegex(params: unknown, record: CheckRecord): CheckVerdict {
  const { pattern, flags } = RegexParams.parse(params);
  const regex = new RegExp(pattern, flags);
  if (record.output === undefined) return NO_OUTPUT;
  const found = regex.test(record.output);
  return verdict(found, `output ${found ? "matches" : "does not match"} ${String(regex)}`);
}

function outputSchema(params: unknown, record: CheckRecord, context: CheckContext): CheckVerdict {
  const parsed = SchemaParams.parse(params);
  const schema = "schema" in parsed ? parsed.schema : context.outputSchema;
  if (!schema) throw new Error("no unit output schema was given to check against");
  assertEnforced(schema, "schema");
  const validator = z.fromJSONSchema(schema);
  if (record.output === undefined) return NO_OUTPUT;
  const output = parseJson(record.output);
  if (output === undefined) return NOT_JSON;
  const result = validator.safeParse(output);
  return verdict(result.success, result.success ? "output matches the schema" : clip(z.prettifyError(result.error)));
}

function labelEquals(params: unknown, record: CheckRecord, context: CheckContext): CheckVerdict {
  const paths = LabelParams.parse(params);
  const gold = valueAt(context.expected, paths.expected);
  if (gold === undefined) throw new Error(`the case has no expected label at ${paths.expected}`);
  if (record.output === undefined) return NO_OUTPUT;
  const output = parseJson(record.output);
  if (output === undefined) return NOT_JSON;
  const actual = valueAt(output, paths.output);
  return verdict(isDeepStrictEqual(actual, gold), clip(`${paths.output} is ${JSON.stringify(actual)}, expected ${JSON.stringify(gold)}`));
}

function toolCalled(params: unknown, record: CheckRecord): CheckVerdict {
  const { tool, min, max = Number.POSITIVE_INFINITY } = CalledParams.parse(params);
  const count = recordedCalls(record).filter((call) => call.tool === tool).length;
  return verdict(count >= min && count <= max, `${tool} called ${count} times, expected ${min} to ${max}`);
}

function toolAbsent(params: unknown, record: CheckRecord): CheckVerdict {
  const { tools } = AbsentParams.parse(params);
  const called = new Set((record.calls ?? []).map((call) => call.tool));
  const used = tools.filter((tool) => called.has(tool));
  if (used.length > 0) return verdict(false, `called ${used.join(", ")}`);
  recordedCalls(record);
  const undecided = tools.filter((tool) => called.has(tool.replace(/\(.*$/, "")));
  if (undecided.length > 0) throw new Error(`cannot tell whether ${undecided.join(", ")} was called: the record holds no call arguments`);
  return verdict(true, `none of ${tools.join(", ")} was called`);
}

function recordedCalls(record: CheckRecord) {
  if (!record.calls) throw new Error("tool calls not recorded");
  if (record.partial) throw new Error("tool calls from before the trial was resumed are not recorded");
  return record.calls;
}

function citationVerified(params: unknown, record: CheckRecord, context: CheckContext): CheckVerdict {
  const { at, findings, min } = CitationParams.parse(params);
  const source = context.sources?.[at];
  if (!source) throw new Error(`no citation source named ${at} was given`);
  if (record.output === undefined) return NO_OUTPUT;
  const cited = findings === undefined ? citationsIn(record.output) : z.array(FindingSchema).safeParse(valueAt(parseJson(record.output), findings)).data;
  if (!cited) return verdict(false, `the output has no list of cited findings at ${findings}`);
  const broken = cited.flatMap((finding) => citationProblem(source, finding) ?? []);
  if (broken.length > 0) return verdict(false, clip(broken.join("; ")));
  return verdict(cited.length >= min, `${cited.length} citations resolve, expected at least ${min}`);
}

function citationProblem(source: LineSource, finding: z.infer<typeof FindingSchema>): string | undefined {
  const { path, quote } = finding;
  const lineStart = finding.lineStart ?? finding.line;
  if (lineStart === undefined) return `${path} is cited with no line`;
  const range = { path, lineStart, lineEnd: finding.lineEnd ?? lineStart };
  if (quote === undefined) return citationHolds(source, range) ? undefined : `${path}:${range.lineStart}-${range.lineEnd} does not resolve`;
  const check = verifyCitation(source, { ...range, quote });
  return check.ok ? undefined : check.detail;
}

function command(params: unknown, _record: CheckRecord, context: CheckContext): CheckVerdict {
  const { argv, timeoutMs = COMMAND_TIMEOUT_MS } = CommandParams.parse(params);
  if (context.workspace === undefined) throw new Error("no trial workspace was given to run the command in");
  const [bin, ...args] = argv;
  const { status, stdout, stderr } = execSafe(bin, args, minimalEnv(), timeoutMs, context.workspace);
  return verdict(status === 0, `${bin} exited ${status}: ${(stderr || stdout).trim().slice(-DETAIL_CHARS)}`);
}

const ANNOTATIONS = ["$schema", "$comment", "title", "description", "examples"];
const ENFORCED_BY_TYPE: Readonly<Record<string, readonly string[]>> = {
  object: ["properties", "required", "additionalProperties"],
  array: ["items", "minItems", "maxItems"],
  string: ["minLength", "maxLength", "pattern"],
  number: ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"],
  integer: ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"],
};

/** `z.fromJSONSchema` drops some keywords without a word, which would pass output the schema rejects, so those are refused. */
function assertEnforced(schema: unknown, at: string): void {
  if (typeof schema === "boolean") return;
  const node = z.record(z.string(), z.unknown()).parse(schema);
  const types = [node.type ?? []].flat().map(String);
  const literal = ["enum", "const"].find((key) => key in node);
  const enforced = literal ? [literal] : types.flatMap((type) => ENFORCED_BY_TYPE[type] ?? []);
  const ignored = Object.keys(node).filter((key) => key !== "type" && !ANNOTATIONS.includes(key) && !enforced.includes(key));
  if (ignored.length > 0) throw new Error(`${at} uses ${ignored.join(", ")}, which this check cannot enforce there`);
  if (literal && "type" in node) assertLiteralsTyped([node[literal]].flat(), node.type, at);
  const properties = z.record(z.string(), z.unknown()).default({}).parse(node.properties);
  const undeclared = z.array(z.string()).default([]).parse(node.required).filter((key) => !Object.hasOwn(properties, key));
  if (undeclared.length > 0) throw new Error(`${at} requires ${undeclared.join(", ")} without declaring it under properties`);
  if (("minItems" in node || "maxItems" in node) && !("items" in node)) throw new Error(`${at} bounds an array without declaring items`);
  for (const [key, child] of Object.entries(properties)) assertEnforced(child, `${at}.${key}`);
  for (const key of ["items", "additionalProperties"]) if (key in node) assertEnforced(node[key], `${at}.${key}`);
}

/** `z.fromJSONSchema` ignores a `type` beside `enum` or `const`, which loses nothing only when every value is of that type. */
function assertLiteralsTyped(values: readonly unknown[], type: unknown, at: string): void {
  const typeOnly: Record<string, unknown> = { type };
  const typed = z.fromJSONSchema(typeOnly);
  if (!values.every((value) => typed.safeParse(value).success)) throw new Error(`${at} lists a value outside its own type, which this check cannot enforce there`);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The value at a dotted path such as `verdict` or `review.verdict`. */
function valueAt(root: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => {
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return undefined;
    return Reflect.get(value, key);
  }, root);
}

const clip = (text: string): string => text.slice(0, DETAIL_CHARS);
