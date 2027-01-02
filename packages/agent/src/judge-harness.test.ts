import { partialFake } from "@titan-design/test-kit";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { codexExecCapabilities } from "./codex-exec.js";
import type { CodexRunRequest, HarnessAdapter, HarnessRunFailure, HarnessRunResult } from "./harness-contracts.js";
import { createJudgeHarness, JudgeConfigSchema } from "./judge-harness.js";
import type { runAgent } from "./run.js";
import type { AgentInit, AgentRunConfig, AgentRunResult, AgentUsage } from "./types.js";

const schema = z.strictObject({ ok: z.boolean() });
const conversation = { harness: "codex", namespace: "judge", nativeId: "t-1" };
const execution = { executionId: "e-1", conversation };

type CodexAnswer =
  | { output: { kind: "structured"; value: unknown } | { kind: "text"; text: string }; usage: HarnessRunResult["usage"] }
  | { failure: HarnessRunFailure };

/** A codex adapter that records its request; a structured answer goes through the request's own schema, as the real one does. */
function fakeCodex(answer: CodexAnswer) {
  const requests: CodexRunRequest<unknown>[] = [];
  const adapter: HarnessAdapter<"codex"> = {
    descriptor: codexExecCapabilities(),
    run: async <T>(request: CodexRunRequest<T>): Promise<HarnessRunResult<T, "codex">> => {
      requests.push(request);
      if ("failure" in answer) return { ok: false, harness: "codex", failure: answer.failure, usage: [] };
      const output = answer.output.kind === "text" ? answer.output : { kind: "structured" as const, value: request.native!.outputSchema!.parse(answer.output.value) };
      return { ok: true, harness: "codex", execution, conversation, output, usage: answer.usage };
    },
  };
  return { adapter, requests };
}

/** A claude-print runner that records its config and answers `{ ok: true }`. */
function recordingRun(seen: AgentRunConfig<unknown>[]): typeof runAgent {
  return async function run<T>(config: AgentRunConfig<T>): Promise<AgentRunResult<T>> {
    seen.push(config);
    return { ok: true, output: config.outputSchema!.parse({ ok: true }), sessionId: "s", usage: partialFake<AgentUsage>(), init: partialFake<AgentInit>() };
  };
}

function usage(input: number, output: number, sequence: number) {
  return {
    model: "gpt-x",
    tokens: { input, output, cachedInput: null, cacheWriteInput: null, reasoningOutput: null, total: null },
    cost: { usd: 0.01 * sequence, kind: "estimate" as const },
    source: "fake",
    kind: "snapshot" as const,
    scope: "conversation" as const,
    scopeId: "c-1",
    epoch: "e",
    sequence,
  };
}

describe("createJudgeHarness", () => {
  it("runs a claude-print judge as one bounded, schema-bound turn on the configured model", async () => {
    const seen: AgentRunConfig<unknown>[] = [];
    const fakeRun: typeof runAgent = async <T,>(config: AgentRunConfig<T>): Promise<AgentRunResult<T>> => {
      seen.push(config);
      const output = config.outputSchema!.parse({ ok: true });
      const modelUsage = { haiku: partialFake<AgentUsage["modelUsage"][string]>({ inputTokens: 40, outputTokens: 5 }) };
      return { ok: true, output, sessionId: "s", usage: { totalCostUsd: 0.002, modelUsage, turns: 1, durationMs: 10 }, init: partialFake<AgentInit>() };
    };
    const config = JudgeConfigSchema.parse({ provider: "claude-print", model: "haiku", max_budget_usd: 0.1 });

    const reply = await createJudgeHarness(config, { runAgent: fakeRun, cwd: "/tmp" })({ prompt: "p", schema });

    expect(seen[0]).toMatchObject({ harness: "claude-print", model: "haiku", maxTurns: 1, maxBudgetUsd: 0.1, outputSchema: schema, inactivityTimeoutMs: 600_000 });
    expect(reply).toEqual({ ok: true, output: { ok: true }, usd: 0.002, tokensIn: 40, tokensOut: 5 });
  });

  it("runs a codex judge read-only on the configured model and effort, counting only the latest usage snapshot", async () => {
    const { adapter, requests } = fakeCodex({ output: { kind: "structured", value: { ok: true } }, usage: [usage(10, 1, 1), usage(30, 4, 2)] });
    const config = JudgeConfigSchema.parse({ provider: "codex", model: "gpt-x", reasoning_effort: "high", wall_time_s: 60 });

    const reply = await createJudgeHarness(config, { codexAdapter: () => adapter, cwd: "/tmp" })({ prompt: "p", schema });

    expect(requests[0]).toMatchObject({ harness: "codex", wallTimeMs: 60_000, native: { model: "gpt-x", reasoningEffort: "high", sandbox: "read-only" } });
    expect(requests[0]!.native!.outputSchema!.jsonSchema).not.toHaveProperty("$schema");
    expect(reply).toEqual({ ok: true, output: { ok: true }, usd: 0.02, tokensIn: 30, tokensOut: 4 });
  });

  it("claude-print judge forwards the call's images to runAgent", async () => {
    const seen: AgentRunConfig<unknown>[] = [];
    const config = JudgeConfigSchema.parse({ provider: "claude-print", model: "haiku" });

    await createJudgeHarness(config, { runAgent: recordingRun(seen), cwd: "/work" })({ prompt: "p", schema, images: ["/sheets/a.png", "/sheets/b.png"] });

    expect(seen[0]!.images).toEqual(["/sheets/a.png", "/sheets/b.png"]);
  });

  it("codex judge forwards the call's images", async () => {
    const { adapter, requests } = fakeCodex({ output: { kind: "structured", value: { ok: true } }, usage: [] });
    const config = JudgeConfigSchema.parse({ provider: "codex", model: "gpt-x" });

    await createJudgeHarness(config, { codexAdapter: () => adapter, cwd: "/work" })({ prompt: "p", schema, images: ["/sheets/a.png", "/sheets/b.png"] });

    expect(requests[0]!.native!.images).toEqual(["/sheets/a.png", "/sheets/b.png"]);
  });

  it("a call with no images is unchanged", async () => {
    const seen: AgentRunConfig<unknown>[] = [];
    const { adapter, requests } = fakeCodex({ output: { kind: "structured", value: { ok: true } }, usage: [] });

    await createJudgeHarness(JudgeConfigSchema.parse({ provider: "claude-print", model: "haiku" }), { runAgent: recordingRun(seen) })({ prompt: "p", schema });
    await createJudgeHarness(JudgeConfigSchema.parse({ provider: "codex", model: "gpt-x" }), { codexAdapter: () => adapter })({ prompt: "p", schema });

    expect(seen[0]).not.toHaveProperty("images");
    expect(requests[0]!.native).not.toHaveProperty("images");
  });

  it("claude-print judge sends the system prompt and input limit apart from the prompt", async () => {
    const seen: AgentRunConfig<unknown>[] = [];
    const config = JudgeConfigSchema.parse({ provider: "claude-print", model: "haiku" });

    await createJudgeHarness(config, { runAgent: recordingRun(seen) })({ prompt: "p", system: "Judge the text.", schema, maxInputTokens: 900 });

    expect(seen[0]).toMatchObject({ prompt: "p", systemPrompt: "Judge the text.", maxInputTokens: 900 });
  });

  it("codex judge sends the system prompt as developer instructions, apart from the prompt", async () => {
    const { adapter, requests } = fakeCodex({ output: { kind: "structured", value: { ok: true } }, usage: [] });
    const config = JudgeConfigSchema.parse({ provider: "codex", model: "gpt-x" });

    await createJudgeHarness(config, { codexAdapter: () => adapter })({ prompt: "p", system: "Judge the text.", schema });

    expect(requests[0]).toMatchObject({ prompt: "p", native: { developerInstructions: "Judge the text." } });
  });

  it("claude-print judge returns the plain text reply of a call with no schema", async () => {
    const seen: AgentRunConfig<unknown>[] = [];
    const textRun: typeof runAgent = async <T,>(config: AgentRunConfig<T>): Promise<AgentRunResult<T>> => {
      seen.push(config);
      return { ok: true, output: z.custom<T>().parse("A shorter report."), sessionId: "s", usage: partialFake<AgentUsage>(), init: partialFake<AgentInit>() };
    };
    const config = JudgeConfigSchema.parse({ provider: "claude-print", model: "haiku" });

    const reply = await createJudgeHarness(config, { runAgent: textRun })({ prompt: "p" });

    expect(reply).toMatchObject({ ok: true, output: "A shorter report." });
    expect(seen[0]).not.toHaveProperty("outputSchema");
  });

  it("codex judge refuses a call with no schema before it runs anything", async () => {
    const { adapter, requests } = fakeCodex({ output: { kind: "text", text: "plain" }, usage: [] });
    const config = JudgeConfigSchema.parse({ provider: "codex", model: "gpt-x" });

    const reply = await createJudgeHarness(config, { codexAdapter: () => adapter })({ prompt: "p" });

    expect(reply).toEqual({ ok: false, reason: "invalid_request: a codex judge needs a schema", usd: 0, tokensIn: 0, tokensOut: 0 });
    expect(requests).toEqual([]);
  });

  it.each([
    ["read more than the limit", [usage(31, 4, 1)], { ok: false, reason: "runtime_error: codex read 31 input tokens, over maxInputTokens 30", tokensIn: 31 }],
    ["reported no usage", [], { ok: false, reason: expect.stringContaining("could not be measured") }],
    ["left its input uncounted", [{ ...usage(1, 4, 1), tokens: { ...usage(1, 4, 1).tokens, input: null } }], { ok: false, reason: expect.stringContaining("could not be measured") }],
    ["stayed at the limit", [usage(30, 4, 1)], { ok: true, output: { ok: true } }],
  ])("codex judge holds maxInputTokens against a call that %s", async (_state, measurements, expected) => {
    const { adapter } = fakeCodex({ output: { kind: "structured", value: { ok: true } }, usage: measurements });
    const config = JudgeConfigSchema.parse({ provider: "codex", model: "gpt-x" });

    const reply = await createJudgeHarness(config, { codexAdapter: () => adapter })({ prompt: "p", schema, maxInputTokens: 30 });

    expect(reply).toMatchObject(expected);
  });

  it("parses a codex text answer through the schema and reports a failed run with its kind", async () => {
    const text: CodexAnswer = { output: { kind: "text", text: '{"ok":"yes"}' }, usage: [] };
    const failed: CodexAnswer = { failure: { kind: "runtime_error", reason: "no cached login" } };
    const config = JudgeConfigSchema.parse({ provider: "codex", model: "gpt-x" });
    const call = (result: CodexAnswer) => createJudgeHarness(config, { codexAdapter: () => fakeCodex(result).adapter })({ prompt: "p", schema });

    expect(await call(text)).toMatchObject({ ok: false, reason: expect.stringMatching(/^schema_invalid: /) });
    expect(await call(failed)).toMatchObject({ ok: false, reason: "runtime_error: no cached login" });
  });

  it("records a codex judge's conversation under the caller's namespace, or judge when none is given", async () => {
    const { adapter, requests } = fakeCodex({ output: { kind: "structured", value: { ok: true } }, usage: [] });
    const config = JudgeConfigSchema.parse({ provider: "codex", model: "gpt-x" });

    await createJudgeHarness(config, { codexAdapter: () => adapter, namespace: "prose" })({ prompt: "p", schema });
    await createJudgeHarness(config, { codexAdapter: () => adapter })({ prompt: "p", schema });

    expect(requests.map((request) => request.target)).toEqual([
      { kind: "fresh", namespace: "prose" },
      { kind: "fresh", namespace: "judge" },
    ]);
  });
});
