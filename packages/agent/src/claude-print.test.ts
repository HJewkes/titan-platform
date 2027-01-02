import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { buildClaudePrintArgs, resolveClaudeBin } from "./claude-print.js";
import { runAgent } from "./run.js";
import type { AgentRunConfig } from "./types.js";

// Records its argv, stdin, env and pid, then behaves per FAKE_MODE.
const FAKE_CLAUDE = `#!/bin/sh
printf '%s\\n' "$@" > "$FAKE_DIR/args.txt"
cat > "$FAKE_DIR/stdin.txt"
env > "$FAKE_DIR/env.txt"
case "$FAKE_MODE" in
  fail) echo "fatal: model endpoint exploded" >&2; exit 3 ;;
  hang) sleep 30 & echo $! > "$FAKE_DIR/sleep.pid"; wait ;;
esac
cat "$FAKE_DIR/result.json"
`;

function cannedResult(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "result", subtype: "success", is_error: false, result: '{"ok":true}', structured_output: { ok: true },
    session_id: "print-sess-1", num_turns: 1, duration_ms: 900, stop_reason: "end_turn", total_cost_usd: 0.0025,
    usage: { input_tokens: 1007, output_tokens: 52, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    modelUsage: { "claude-sonnet-5": { inputTokens: 1007, outputTokens: 52, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: 0.0025, contextWindow: 1_000_000, maxOutputTokens: 64_000 } },
    ...overrides,
  };
}

const okSchema = z.object({ ok: z.boolean() });
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "claude-print-test-"));
  installExecutable(join(dir, "claude"), FAKE_CLAUDE);
  writeFileSync(join(dir, "result.json"), JSON.stringify(cannedResult()));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

// cp writes in a process that has exited before the first exec, so a concurrent fork never holds the target open for writing (ETXTBSY).
function installExecutable(file: string, contents: string): void {
  const staging = `${file}.staging`;
  writeFileSync(staging, contents);
  chmodSync(staging, 0o755);
  execFileSync("cp", ["-p", staging, file]);
  rmSync(staging);
}

function fakeEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { PATH: `${dir}:/usr/bin:/bin`, HOME: "/home/tester", FAKE_DIR: dir, ...extra };
}

function printConfig<T>(overrides: Partial<AgentRunConfig<T>> = {}): AgentRunConfig<T> {
  return { harness: "claude-print", prompt: "Reply with the JSON", cwd: dir, maxTurns: 1, maxBudgetUsd: 0.5, ...overrides };
}

function recorded(file: string): string {
  return readFileSync(join(dir, file), "utf8");
}

async function whenRecorded(file: string): Promise<void> {
  while (!existsSync(join(dir, file))) await new Promise(resolve => setTimeout(resolve, 20));
}

// A killed orphan stays a zombie until init reaps it, and kill(pid, 0) still succeeds on a zombie.
function isRunning(pid: number): boolean {
  try {
    const state = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).trim();
    return state !== "" && !state.startsWith("Z");
  } catch {
    return false;
  }
}

async function expectKilled(pidFile: string): Promise<void> {
  const pid = Number(recorded(pidFile));
  await vi.waitFor(() => expect(isRunning(pid)).toBe(false), { timeout: 2_000, interval: 20 });
}

const MEASURED = { inputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 4 };
const UNREADABLE_COUNTS = Object.keys(MEASURED).flatMap(field =>
  [undefined, null, -1, "5"].map((count): [string, unknown] => [`${String(count)} in ${field}`, { "claude-sonnet-5": { ...MEASURED, [field]: count } }]));

describe("claude-print harness", () => {
  it("returns structured output, usage and the model from the JSON result", async () => {
    const result = await runAgent(printConfig({ outputSchema: okSchema, model: "sonnet", systemPrompt: "Answer in JSON." }), { env: fakeEnv() });

    expect(result).toMatchObject({ ok: true, output: { ok: true }, sessionId: "print-sess-1", init: { model: "claude-sonnet-5", tools: [] } });
    expect(result.ok && result.usage.totalCostUsd).toBe(0.0025);
    expect(result.ok && result.usage.modelUsage["claude-sonnet-5"]?.inputTokens).toBe(1007);
    expect(recorded("stdin.txt")).toBe("Reply with the JSON");
    const args = recorded("args.txt").split("\n");
    expect(args).toEqual(expect.arrayContaining(["-p", "--strict-mcp-config", "--system-prompt", "Answer in JSON.", "--json-schema"]));
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args[args.indexOf("--max-turns") + 1]).toBe("2");
  });

  it.each(["see @/etc/hosts", "see @notes.txt", 'see @"/a b"', "@notes.txt opens the prompt"])("sends %j to the CLI with no ASCII at sign", async prompt => {
    const result = await runAgent(printConfig({ prompt }), { env: fakeEnv() });

    expect(result.ok).toBe(true);
    expect(recorded("stdin.txt")).toBe(prompt.replace("@", "\uFF20"));
  });

  it("escapes mentions in the text part of a prompt sent with an image", async () => {
    const image = join(dir, "sheet.png");
    writeFileSync(image, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    const result = await runAgent(printConfig({ prompt: "see @notes.txt", images: [image] }), { env: fakeEnv() });

    expect(result.ok).toBe(true);
    const line: unknown = JSON.parse(recorded("stdin.txt"));
    expect(line).toMatchObject({ message: { content: [{ type: "image" }, { type: "text", text: "see \uFF20notes.txt" }] } });
  });

  it.each([
    ["structured", { structured_output: { name: "\uFF20titan-design/x" } }, { outputSchema: z.object({ name: z.string() }) }, { name: "@titan-design/x" }],
    ["text", { result: "\uFF20titan-design/x" }, {}, "@titan-design/x"],
  ])("gives back the ASCII at sign in a %s reply", async (_kind, reply, overrides: Partial<AgentRunConfig<unknown>>, output) => {
    writeFileSync(join(dir, "result.json"), JSON.stringify(cannedResult(reply)));

    const result = await runAgent(printConfig({ prompt: "Name the package like @titan-design/y", ...overrides }), { env: fakeEnv() });

    expect(result).toMatchObject({ ok: true, output });
  });

  it.each([
    ["cache reads", { cacheReadInputTokens: 50_000, cacheCreationInputTokens: 0 }],
    ["cache writes", { cacheReadInputTokens: 0, cacheCreationInputTokens: 50_000 }],
  ])("fails with the usage when %s push the call over maxInputTokens", async (_source, cached) => {
    const modelUsage = { "claude-sonnet-5": { inputTokens: 2, outputTokens: 5, costUSD: 0.01, ...cached } };
    writeFileSync(join(dir, "result.json"), JSON.stringify(cannedResult({ modelUsage })));

    const over = await runAgent(printConfig({ maxInputTokens: 50_001 }), { env: fakeEnv() });
    const within = await runAgent(printConfig({ maxInputTokens: 50_002 }), { env: fakeEnv() });

    expect(over).toMatchObject({ ok: false, failure: { kind: "runtime_error", reason: expect.stringContaining("50002") }, usage: { modelUsage } });
    expect(within.ok).toBe(true);
  });

  it.each([
    ["absent", undefined],
    ["null", null],
    ["empty", {}],
    ["all zeros", { "claude-sonnet-5": { inputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } }],
    ["holding a null model entry", { "claude-sonnet-5": null }],
    ["measured for only one of two models", { "claude-sonnet-5": MEASURED, "claude-haiku-4-5": {} }],
    ["all zeros for one of two models", { "claude-sonnet-5": MEASURED, "claude-haiku-4-5": { inputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } }],
    ...UNREADABLE_COUNTS,
  ] as [string, unknown][])("refuses a call under maxInputTokens when its modelUsage is %s", async (_state, modelUsage) => {
    writeFileSync(join(dir, "result.json"), JSON.stringify(cannedResult({ modelUsage })));

    const limited = await runAgent(printConfig({ maxInputTokens: 100 }), { env: fakeEnv() });
    const unlimited = await runAgent(printConfig(), { env: fakeEnv() });

    expect(limited).toMatchObject({ ok: false, failure: { kind: "runtime_error", reason: expect.stringContaining("could not be measured") } });
    expect(unlimited.ok).toBe(true);
  });

  it("passes the requested effort to the CLI as --effort", async () => {
    const result = await runAgent(printConfig({ effort: "low" }), { env: fakeEnv() });

    expect(result.ok).toBe(true);
    const args = recorded("args.txt").split("\n");
    expect(args).toContain("--effort");
    expect(args[args.indexOf("--effort") + 1]).toBe("low");
  });

  it.each([
    ["effort", { effort: "low" }],
    ["maxInputTokens", { maxInputTokens: 0 }],
  ] as [string, Partial<AgentRunConfig>][])("the SDK harness throws before starting when given %s", async (field, option) => {
    const outcome = await runAgent({ ...printConfig(option), harness: "claude-code" }, { env: fakeEnv() }).catch((error: unknown) => error);

    expect(outcome).toBeInstanceOf(TypeError);
    expect(String(outcome)).toContain(`${field} is supported only by the claude-print harness`);
  });

  it.each([
    ["one turn for a plain-text call", {}, "1"],
    ["two turns for a schema call configured with one", { outputSchema: okSchema }, "2"],
    ["the configured turns for a schema call configured with more", { outputSchema: okSchema, maxTurns: 4 }, "4"],
    ["the configured turns for a plain-text call configured with more", { maxTurns: 3 }, "3"],
  ])("passes --max-turns as %s", (_scenario, overrides: Partial<AgentRunConfig<unknown>>, expected) => {
    const args = buildClaudePrintArgs(printConfig(overrides));

    expect(args[args.indexOf("--max-turns") + 1]).toBe(expected);
  });

  it("reports error_max_turns as a retryable runtime_error with the call's usage", async () => {
    const maxedOut = { subtype: "error_max_turns", is_error: true, errors: ["max_turns: Reached maximum number of turns (2)"], result: undefined, structured_output: undefined };
    writeFileSync(join(dir, "result.json"), JSON.stringify(cannedResult(maxedOut)));

    const result = await runAgent(printConfig({ outputSchema: okSchema }), { env: fakeEnv() });

    expect(result).toMatchObject({ ok: false, failure: { kind: "runtime_error" }, usage: { totalCostUsd: 0.0025 } });
    expect(!result.ok && result.failure.reason).toContain("--max-turns 2");
  });

  it("returns the result text when no schema is given", async () => {
    const result = await runAgent(printConfig(), { env: fakeEnv() });

    expect(result).toMatchObject({ ok: true, output: '{"ok":true}' });
  });

  it("fails as schema_invalid when the answer does not match the zod schema", async () => {
    writeFileSync(join(dir, "result.json"), JSON.stringify(cannedResult({ result: '{"ok":"yes"}', structured_output: { ok: "yes" } })));

    const result = await runAgent(printConfig({ outputSchema: okSchema }), { env: fakeEnv() });

    expect(result).toMatchObject({ ok: false, failure: { kind: "schema_invalid" }, sessionId: "print-sess-1" });
  });

  it("fails as runtime_error carrying stderr when the CLI exits non-zero without a result", async () => {
    const result = await runAgent(printConfig(), { env: fakeEnv({ FAKE_MODE: "fail" }) });

    expect(result).toMatchObject({ ok: false, failure: { kind: "runtime_error" } });
    expect(!result.ok && result.failure.reason).toContain("code 3");
    expect(!result.ok && result.failure.reason).toContain("fatal: model endpoint exploded");
  });

  it("maps an is_error result through the shared failure taxonomy", async () => {
    writeFileSync(join(dir, "result.json"), JSON.stringify(cannedResult({ is_error: true, result: "API Error: 429 rate limit exceeded" })));

    const result = await runAgent(printConfig(), { env: fakeEnv() });

    expect(result).toMatchObject({ ok: false, failure: { kind: "rate_limited" } });
  });

  it("reports a logged-out CLI as auth_misconfigured", async () => {
    writeFileSync(join(dir, "result.json"), JSON.stringify(cannedResult({ is_error: true, result: "Not logged in · Please run /login" })));

    const result = await runAgent(printConfig(), { env: fakeEnv() });

    expect(result).toMatchObject({ ok: false, failure: { kind: "auth_misconfigured" } });
  });

  it("fails as inactivity_timeout when the CLI runs past the deadline", async () => {
    const result = await runAgent(printConfig({ inactivityTimeoutMs: 50 }), { env: fakeEnv({ FAKE_MODE: "hang" }) });

    expect(result).toMatchObject({ ok: false, failure: { kind: "inactivity_timeout", timeoutMs: 50 } });
  });

  // The deadline and an abort share one stop path, so this also covers the timeout's group kill.
  it("kills the child process group and fails as aborted when the caller aborts", async () => {
    const controller = new AbortController();
    void whenRecorded("sleep.pid").then(() => controller.abort("caller gave up"));

    const result = await runAgent(printConfig({ signal: controller.signal }), { env: fakeEnv({ FAKE_MODE: "hang" }) });

    expect(result).toEqual({ ok: false, failure: { kind: "aborted", reason: "caller gave up" } });
    await expectKilled("sleep.pid");
  });

  it("starts without CLAUDE_CODE_OAUTH_TOKEN and still strips metered credentials", async () => {
    const env = fakeEnv({ ANTHROPIC_API_KEY: "sk-ant-api-test", ANTHROPIC_AUTH_TOKEN: "bearer-test", CLAUDECODE: "1" });

    const result = await runAgent(printConfig(), { env });

    expect(result.ok).toBe(true);
    const childEnv = recorded("env.txt");
    expect(childEnv).not.toContain("ANTHROPIC_API_KEY");
    expect(childEnv).not.toContain("ANTHROPIC_AUTH_TOKEN");
    expect(childEnv).not.toContain("CLAUDECODE=");
    expect(childEnv).toContain("HOME=/home/tester");
  });

  it("keeps the API key only when allowApiKeyBilling is set", async () => {
    const result = await runAgent(printConfig({ allowApiKeyBilling: true }), { env: fakeEnv({ ANTHROPIC_API_KEY: "sk-ant-api-test" }) });

    expect(result.ok).toBe(true);
    expect(recorded("env.txt")).toContain("ANTHROPIC_API_KEY=sk-ant-api-test");
  });

  it("the SDK harness still refuses to start without CLAUDE_CODE_OAUTH_TOKEN", async () => {
    const result = await runAgent({ ...printConfig(), harness: "claude-code" }, { env: fakeEnv() });

    expect(result).toMatchObject({ ok: false, failure: { kind: "auth_misconfigured" } });
  });

  it("throws before spawning when the config asks for tools, MCP or resume", async () => {
    await expect(runAgent(printConfig({ tools: ["Read"] }), { env: fakeEnv() })).rejects.toThrow(/tools is not supported/);
    await expect(runAgent(printConfig({ resumeSessionId: "s" }), { env: fakeEnv() })).rejects.toThrow(/resumeSessionId/);
    await expect(runAgent(printConfig({ tools: [] }), { env: fakeEnv() })).resolves.toMatchObject({ ok: true });
  });

  it("fails as runtime_error when no claude binary is on PATH", async () => {
    const result = await runAgent(printConfig(), { env: { PATH: "/nonexistent" } });

    expect(result).toMatchObject({ ok: false, failure: { kind: "runtime_error", reason: expect.stringContaining("CLAUDE_BIN") } });
  });
});

describe("resolveClaudeBin", () => {
  it("prefers CLAUDE_BIN, then the first executable file named claude on PATH", () => {
    expect(resolveClaudeBin({ CLAUDE_BIN: "/opt/claude", PATH: dir })).toBe("/opt/claude");
    expect(resolveClaudeBin({ PATH: `/nonexistent:${dir}` })).toBe(join(dir, "claude"));
  });
});

describe("buildClaudePrintArgs", () => {
  it("passes a JSON Schema without the draft 2020-12 header the CLI rejects", () => {
    const args = buildClaudePrintArgs(printConfig({ outputSchema: okSchema }));

    const schema: unknown = JSON.parse(args[args.indexOf("--json-schema") + 1]!);
    expect(schema).not.toHaveProperty("$schema");
    expect(schema).toMatchObject({ type: "object", required: ["ok"] });
  });

  it("runs bare: no tools, no MCP servers, no settings files and no skills or slash commands", () => {
    const args = buildClaudePrintArgs(printConfig());

    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args[args.indexOf("--setting-sources") + 1]).toBe("");
    expect(args).toEqual(expect.arrayContaining(["--strict-mcp-config", "--disable-slash-commands"]));
  });

  it("omits model, effort, system prompt and schema flags when they are not configured", () => {
    const args = buildClaudePrintArgs(printConfig());

    expect(args).not.toContain("--model");
    expect(args).not.toContain("--effort");
    expect(args).not.toContain("--system-prompt");
    expect(args).not.toContain("--json-schema");
    expect(args[args.indexOf("--max-budget-usd") + 1]).toBe("0.5");
  });
});
