import { z } from "zod";
import type { CheckRecord, CheckVerdict } from "./metric.js";
import { clip, DETAIL_CHARS, parseJson, valueAt, verdict, type CheckContext } from "./context.js";
import { supervise } from "./supervise.js";

const COMMAND_TIMEOUT_MS = 300_000;
/** A longer timer fires at once. */
const MAX_TIMER_MS = 2_147_483_647;

const VERDICT_PATH = /^[\w-]+(?:\[[\w-]+=[\w-]+\])?(?:\.[\w-]+(?:\[[\w-]+=[\w-]+\])?)*$/;
const VERDICT_STEP = /^([\w-]+)(?:\[([\w-]+)=([\w-]+)\])?$/;
const PLACEHOLDER = /^\{(\w+)\}$/;

const CommandParams = z.strictObject({
  argv: z.tuple([z.string().min(1)], z.string()),
  timeoutMs: z.number().int().positive().max(MAX_TIMER_MS).optional(),
  /** Path to the case's named artifacts; each is passed as `--in name=value`. */
  in: z.string().min(1).optional(),
  /** Path to the verdict in the JSON the command prints, such as `checks[name=l0]`. */
  verdict: z.string().regex(VERDICT_PATH).optional(),
  /** Whether the command must report this verdict as a gate. */
  gate: z.boolean().optional(),
  judge: z.boolean().optional(),
});
type CommandParams = z.infer<typeof CommandParams>;

const ArtifactsSchema = z.record(z.string().min(1), z.string().min(1));
const ReportedVerdict = z.object({ pass: z.boolean(), gate: z.boolean().default(false), detail: z.string().default("") });

type Exit = ReturnType<typeof supervise>;
/** One evaluation's finished commands, so every check that reads one command's JSON reads the same run of it. */
export type CommandRuns = Map<string, Exit | Error>;

export function command(params: unknown, _record: CheckRecord, context: CheckContext, runs: CommandRuns): CheckVerdict {
  const parsed = CommandParams.parse(params);
  if (parsed.judge) throw new Error("a command that runs a judge is not implemented in E4");
  if (parsed.gate !== undefined && parsed.verdict === undefined) throw new Error("gate needs a verdict to read it from");
  if (context.workspace === undefined) throw new Error("no trial workspace was given to run the command in");
  const [name, ...rest] = parsed.argv;
  const args = [...rest.map((arg) => filled(arg, context)), ...artifactArgs(parsed, context)];
  const bin = context.bins && Object.hasOwn(context.bins, name) ? context.bins[name] ?? name : name;
  const run = () => supervise(bin, args, context.workspace ?? "", parsed.timeoutMs ?? COMMAND_TIMEOUT_MS);
  if (parsed.verdict !== undefined) return reportedVerdict(parsed.verdict, parsed.gate, name, sharedRun(runs, JSON.stringify([bin, args, parsed.timeoutMs]), run));
  const { status, stdout, stderr } = run();
  return verdict(status === 0, `${name} exited ${status}: ${tail(stderr || stdout)}`);
}

/** A failure is shared too, so a command that hangs is waited for once. */
function sharedRun(runs: CommandRuns, key: string, run: () => Exit): Exit {
  const settled = runs.get(key) ?? attempt(run);
  runs.set(key, settled);
  if (settled instanceof Error) throw settled;
  return settled;
}

function attempt(run: () => Exit): Exit | Error {
  try {
    return run();
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

function filled(arg: string, context: CheckContext): string {
  const key = PLACEHOLDER.exec(arg)?.[1];
  if (key === undefined) return arg;
  const value = context.values && Object.hasOwn(context.values, key) ? context.values[key] : undefined;
  if (value === undefined) throw new Error(`no value was given for ${arg}`);
  return value;
}

function artifactArgs(params: CommandParams, context: CheckContext): string[] {
  if (params.in === undefined) return [];
  const artifacts = ArtifactsSchema.safeParse(valueAt({ input: context.input }, params.in));
  if (!artifacts.success) throw new Error(`the case has no named artifacts at ${params.in}`);
  return Object.entries(artifacts.data).flatMap(([name, value]) => ["--in", `${name}=${value}`]);
}

/** The exit code is not read: a stage whose gate failed exits 1 and still prints every verdict. */
function reportedVerdict(path: string, gate: boolean | undefined, name: string, { status, stdout, stderr }: Exit): CheckVerdict {
  const printed = parseJson(stdout);
  if (printed === undefined) throw new Error(`${name} exited ${status} and printed no JSON: ${tail(stderr || stdout)}`);
  const reported = ReportedVerdict.safeParse(path.split(".").reduce(stepInto, printed));
  if (!reported.success) throw new Error(`${name} exited ${status} and reported no single verdict at ${path}`);
  const { pass, detail } = reported.data;
  if (gate !== undefined && reported.data.gate !== gate) throw new Error(`${path} is declared with gate ${gate} and reported with gate ${reported.data.gate}`);
  return verdict(pass, clip(`${path} ${pass ? "passed" : "failed"}: ${detail}`));
}

/** Takes one step of a verdict path; `rows[stage=eval]` needs exactly one row that matches. */
function stepInto(value: unknown, step: string): unknown {
  const [, name = "", key, wanted] = VERDICT_STEP.exec(step) ?? [];
  const member = valueAt(value, name);
  if (key === undefined) return member;
  const matches = Array.isArray(member) ? member.filter((entry: unknown) => valueAt(entry, key) === wanted) : [];
  return matches.length === 1 ? matches[0] : undefined;
}

const tail = (text: string): string => text.trim().slice(-DETAIL_CHARS);
