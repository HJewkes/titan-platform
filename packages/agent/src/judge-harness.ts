import { foldUsage } from "@titan-design/agent-protocol";
import { toJSONSchema, z, type ZodType } from "zod";
import { createCodexExecAdapter } from "./codex-exec.js";
import type { HarnessAdapter, HarnessRunResult } from "./harness-contracts.js";
import { runAgent } from "./run.js";
import type { AgentRunResult } from "./types.js";

export const JUDGE_PROVIDERS = ["claude-print", "codex"] as const;

/**
 * Which model judges, and through which runtime. It comes from a config file, never a constant,
 * so a held-out judge is a config swap; its identity is part of every eval_version.
 */
export const JudgeConfigSchema = z
  .object({
    provider: z.enum(JUDGE_PROVIDERS),
    model: z.string().min(1),
    reasoning_effort: z.string().min(1).optional(),
    max_budget_usd: z.number().positive().default(0.5),
    wall_time_s: z.number().positive().default(600),
    /** Where this host keeps the codex binary; a host detail, so it is not part of the judge's identity. */
    executable_path: z.string().min(1).optional(),
  })
  .strict();

export type JudgeConfig = z.infer<typeof JudgeConfigSchema>;

/** The parts of a config that can change a verdict; budget, deadline and binary path only run it. */
export const judgeIdentity = ({ provider, model, reasoning_effort }: JudgeConfig) => ({ provider, model, ...(reasoning_effort ? { reasoning_effort } : {}) });

export const judgeLabel = (config: JudgeConfig): string =>
  `${config.provider}:${config.model}${config.reasoning_effort ? `@${config.reasoning_effort}` : ""}`;

export interface JudgeCall<T = string> {
  prompt: string;
  /**
   * The caller's own instructions, kept apart from the text being judged. Trusted: it is sent as written, so untrusted
   * text belongs in `prompt`. Claude gets it in place of the CLI's default prompt, Codex as developer instructions on top of its own.
   */
  system?: string;
  /** Without one the reply is the model's plain text. A codex judge refuses a call that has none. */
  schema?: ZodType<T>;
  /** Absolute paths to PNG or JPEG files the judge looks at; omitted for a text-only call. */
  images?: readonly string[];
  /** Fails a call that read more input tokens, cached ones included, or did not report them. Checked after the spend. */
  maxInputTokens?: number;
}

export type JudgeReply<T> =
  | { ok: true; output: T; usd: number; tokensIn: number; tokensOut: number }
  | { ok: false; reason: string; usd: number; tokensIn: number; tokensOut: number };

/** One fresh, tool-less model call that returns schema-valid JSON, or text when the call has no schema. Tests pass a fake. */
export type JudgeHarness = <T = string>(call: JudgeCall<T>) => Promise<JudgeReply<T>>;

export interface JudgeHarnessDeps {
  runAgent?: typeof runAgent;
  codexAdapter?: () => HarnessAdapter<"codex">;
  cwd?: string;
  /** Namespace a codex judge's conversations are recorded under; defaults to "judge". */
  namespace?: string;
}

function claudePrintReply<T>(result: AgentRunResult<T>): JudgeReply<T> {
  const models = Object.values(result.usage?.modelUsage ?? {});
  const spend = {
    usd: result.usage?.totalCostUsd ?? 0,
    tokensIn: models.reduce((sum, m) => sum + m.inputTokens, 0),
    tokensOut: models.reduce((sum, m) => sum + m.outputTokens, 0),
  };
  return result.ok ? { ok: true, output: result.output, ...spend } : { ok: false, reason: `${result.failure.kind}: ${result.failure.reason}`, ...spend };
}

function codexSpend(result: HarnessRunResult<unknown, "codex">) {
  const measurements = foldUsage(result.usage).measurements;
  return {
    usd: measurements.reduce((sum, m) => sum + (m.cost?.usd ?? 0), 0),
    tokensIn: measurements.reduce((sum, m) => sum + (m.tokens.input ?? 0), 0),
    tokensOut: measurements.reduce((sum, m) => sum + (m.tokens.output ?? 0), 0),
  };
}

function codexOutput<T>(result: Extract<HarnessRunResult<T, "codex">, { ok: true }>, schema: ZodType<T>): T {
  return result.output.kind === "structured" ? result.output.value : schema.parse(JSON.parse(result.output.text));
}

/** Codex rejects zod's draft 2020-12 header the same way the claude CLI does. */
function codexSchema<T>(schema: ZodType<T>) {
  const jsonSchema = { ...toJSONSchema(schema) } as Record<string, unknown>;
  delete jsonSchema.$schema;
  return { jsonSchema, parse: (value: unknown) => schema.parse(value) };
}

/** Codex counts cached tokens inside its input count, so the one number is the whole read. */
function codexInputFailure(result: HarnessRunResult<unknown, "codex">, limit: number | undefined): string | undefined {
  if (limit === undefined) return undefined;
  const { measurements } = foldUsage(result.usage);
  if (measurements.length === 0 || measurements.some((m) => m.tokens.input === null)) {
    return `runtime_error: codex input tokens could not be measured against maxInputTokens ${limit}`;
  }
  const { tokensIn } = codexSpend(result);
  return tokensIn > limit ? `runtime_error: codex read ${tokensIn} input tokens, over maxInputTokens ${limit}` : undefined;
}

function codexHarness(config: JudgeConfig, adapter: HarnessAdapter<"codex">, cwd: string, namespace: string): JudgeHarness {
  return async <T>({ prompt, system, schema, images, maxInputTokens }: JudgeCall<T>): Promise<JudgeReply<T>> => {
    if (!schema) return { ok: false, reason: "invalid_request: a codex judge needs a schema", usd: 0, tokensIn: 0, tokensOut: 0 };
    const result = await adapter.run<T>({
      harness: "codex",
      prompt,
      cwd,
      target: { kind: "fresh", namespace },
      wallTimeMs: config.wall_time_s * 1000,
      native: {
        model: config.model,
        sandbox: "read-only",
        outputSchema: codexSchema(schema),
        ...(system ? { developerInstructions: system } : {}),
        ...(images?.length ? { images } : {}),
        ...(config.reasoning_effort ? { reasoningEffort: config.reasoning_effort } : {}),
      },
    });
    const spend = codexSpend(result);
    if (!result.ok) return { ok: false, reason: `${result.failure.kind}: ${result.failure.reason}`, ...spend };
    const overInput = codexInputFailure(result, maxInputTokens);
    if (overInput) return { ok: false, reason: overInput, ...spend };
    try {
      return { ok: true, output: codexOutput(result, schema), ...spend };
    } catch (error) {
      return { ok: false, reason: `schema_invalid: ${error instanceof Error ? error.message : String(error)}`, ...spend };
    }
  };
}

/** Builds the harness the config names. Codex bills nothing per call here, so its budget is a deadline only. */
export function createJudgeHarness(config: JudgeConfig, deps: JudgeHarnessDeps = {}): JudgeHarness {
  const cwd = deps.cwd ?? process.cwd();
  if (config.provider === "codex") {
    const adapter = deps.codexAdapter?.() ?? createCodexExecAdapter({ auth: "cached-cli", ...(config.executable_path ? { executablePath: config.executable_path } : {}) });
    return codexHarness(config, adapter, cwd, deps.namespace ?? "judge");
  }
  const run = deps.runAgent ?? runAgent;
  return async <T>({ prompt, system, schema, images, maxInputTokens }: JudgeCall<T>) =>
    claudePrintReply(
      await run<T>({
        harness: "claude-print",
        prompt,
        ...(system !== undefined ? { systemPrompt: system } : {}),
        ...(images?.length ? { images } : {}),
        cwd,
        model: config.model,
        ...(schema ? { outputSchema: schema } : {}),
        ...(maxInputTokens !== undefined ? { maxInputTokens } : {}),
        maxTurns: 1,
        maxBudgetUsd: config.max_budget_usd,
        inactivityTimeoutMs: config.wall_time_s * 1000,
      }),
    );
}
