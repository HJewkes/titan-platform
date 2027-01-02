import { isAbsolute, join, normalize } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { citationHolds, citationsIn, verifyCitation, type LineSource } from "@titan-design/evidence";
import { visibleLines } from "@titan-design/session-read";
import { z } from "zod";
import type { CheckSpec } from "../spec/index.js";
import { command, type CommandRuns } from "./command.js";
import { clip, parseJson, valueAt, verdict, type CheckContext } from "./context.js";
import type { CheckRecord, CheckVerdict } from "./metric.js";

type DeterministicCheck = Extract<CheckSpec, { family: "deterministic" }>;
type Evaluator = (params: unknown, record: CheckRecord, context: CheckContext, runs: CommandRuns) => CheckVerdict;

/** Strict, so a param this engine does not implement is an error and never silently ignored. */
const SchemaParams = z.union([z.strictObject({ from: z.literal("unit.output") }), z.strictObject({ schema: z.record(z.string(), z.unknown()) })]);
const RegexParams = z.strictObject({ pattern: z.string().min(1), flags: z.string().optional() });
const ClosingLineParams = z.strictObject({ closingLine: z.string().regex(/^[\w-]+$/), equals: z.string().min(1) });
const LabelParams = z.strictObject({ output: z.string().min(1), expected: z.string().min(1) });
const CitationParams = z.strictObject({ at: z.string().min(1), findings: z.string().min(1).optional(), min: z.number().int().nonnegative().default(0) });
const TOOL_NAME = z.string().regex(/^[\w-]+$/, "a tool must be an exact name; the record holds no call arguments to match");
const TOOL_RULE = z.string().regex(/^[\w-]+(?:\(.+\))?$/, "a tool must be an exact name or Name(pattern)");
const CalledParams = z.strictObject({ tool: TOOL_NAME, min: z.number().int().nonnegative().default(1), max: z.number().int().nonnegative().optional() });
const AbsentParams = z.strictObject({ tools: z.array(TOOL_RULE).min(1) });
const FileReadParams = z.strictObject({ anyOf: z.string().min(1), min: z.number().int().positive().default(1) });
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
  "trace.file_read": fileRead,
  "citation.verified": citationVerified,
  command,
};

const READS_OUTPUT: ReadonlySet<DeterministicCheck["type"]> = new Set(["output.regex", "output.schema", "label.equals", "citation.verified"]);

export function evaluateDeterministic(check: DeterministicCheck, record: CheckRecord, context: CheckContext, runs: CommandRuns): CheckVerdict {
  const evaluate = EVALUATORS[check.type];
  if (!evaluate) throw new Error(`${check.type} is not implemented in E4`);
  if (READS_OUTPUT.has(check.type) && check.scope !== "trial") throw new Error(`the record holds only the trial's output, not the output of ${check.scope}`);
  return evaluate(check.params, record, context, runs);
}

const NO_OUTPUT = verdict(false, "the trial produced no output");
const NOT_JSON = verdict(false, "the output is not JSON");

function outputRegex(params: unknown, record: CheckRecord, context: CheckContext): CheckVerdict {
  const closing = ClosingLineParams.safeParse(params);
  if (closing.success) return closingLine(closing.data, record, context);
  const { pattern, flags } = RegexParams.parse(params);
  const regex = new RegExp(pattern, flags);
  if (record.output === undefined) return NO_OUTPUT;
  const found = regex.test(record.output);
  return verdict(found, `output ${found ? "matches" : "does not match"} ${String(regex)}`);
}

/** Compares the last visible `Name: value` line, read as the live verdict parser reads it: fenced and quoted lines do not count. */
function closingLine({ closingLine: name, equals }: z.infer<typeof ClosingLineParams>, record: CheckRecord, context: CheckContext): CheckVerdict {
  const expected = valueAt({ input: context.input }, equals);
  if (typeof expected !== "string" || expected === "") throw new Error(`the case has no text at ${equals}`);
  if (record.output === undefined) return NO_OUTPUT;
  const line = visibleLines(record.output).filter((text) => text?.startsWith(`${name}:`)).at(-1);
  if (line == null) return verdict(false, `the output has no closing ${name} line`);
  return verdict(line === `${name}: ${expected}`, clip(`the closing line is "${line}", expected "${name}: ${expected}"`));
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
  const called = new Set(recordedCalls(record).map((call) => call.tool));
  const used = tools.filter((tool) => called.has(tool));
  if (used.length > 0) return verdict(false, `called ${used.join(", ")}`);
  const undecided = tools.filter((tool) => called.has(tool.replace(/\(.*$/, "")));
  if (undecided.length > 0) throw new Error(`cannot tell whether ${undecided.join(", ")} was called: the record holds no call arguments`);
  return verdict(true, `none of ${tools.join(", ")} was called`);
}

/** Counts distinct files of the set that a `Read` call opened without an error. */
function fileRead(params: unknown, record: CheckRecord, context: CheckContext): CheckVerdict {
  const { anyOf, min } = FileReadParams.parse(params);
  const files = context.fileSets && Object.hasOwn(context.fileSets, anyOf) ? context.fileSets[anyOf] : undefined;
  if (!files) throw new Error(`no file set named ${anyOf} was given`);
  if (files.paths.length < min) throw new Error(`${anyOf} names ${files.paths.length} files, fewer than the ${min} to read`);
  const calls = recordedCalls(record).filter((call) => !call.isError);
  const opened = new Set(calls.flatMap((call) => (call.tool === "Read" && call.path !== undefined ? absolute(call.path, context) : [])));
  const read = files.paths.filter((path) => files.roots.some((root) => opened.has(join(root, path))));
  if (read.length >= min) return verdict(true, clip(`read ${read.join(", ")}`));
  if (calls.some((call) => call.tool === "Bash" || (call.tool === "Read" && call.path === undefined))) {
    throw new Error(`cannot tell whether ${anyOf} was read: the record does not hold what every Read and Bash call opened`);
  }
  return verdict(false, `read ${read.length} files of ${anyOf}, expected at least ${min}`);
}

function absolute(path: string, { workspace }: CheckContext): string[] {
  if (isAbsolute(path)) return [normalize(path)];
  return workspace === undefined ? [] : [join(workspace, path)];
}

function recordedCalls(record: CheckRecord) {
  if (!record.calls) throw new Error("tool calls not recorded");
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
  const enforced = "enum" in node || "const" in node ? ["enum", "const"] : types.flatMap((type) => ENFORCED_BY_TYPE[type] ?? []);
  const ignored = Object.keys(node).filter((key) => key !== "type" && !ANNOTATIONS.includes(key) && !enforced.includes(key));
  if (ignored.length > 0) throw new Error(`${at} uses ${ignored.join(", ")}, which this check cannot enforce there`);
  const properties = z.record(z.string(), z.unknown()).default({}).parse(node.properties);
  const undeclared = z.array(z.string()).default([]).parse(node.required).filter((key) => !Object.hasOwn(properties, key));
  if (undeclared.length > 0) throw new Error(`${at} requires ${undeclared.join(", ")} without declaring it under properties`);
  if (("minItems" in node || "maxItems" in node) && !("items" in node)) throw new Error(`${at} bounds an array without declaring items`);
  for (const [key, child] of Object.entries(properties)) assertEnforced(child, `${at}.${key}`);
  for (const key of ["items", "additionalProperties"]) if (key in node) assertEnforced(node[key], `${at}.${key}`);
}
