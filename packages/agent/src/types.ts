import type {
  AgentDefinition,
  HookCallbackMatcher,
  HookEvent,
  McpServerConfig,
  ModelUsage,
  PermissionMode,
  SDKMessage,
  SettingSource,
} from "@anthropic-ai/claude-agent-sdk";
import type { ZodError, ZodType } from "zod";
import type { AgentRunHarness } from "./harness-contracts.js";

/** Why a run ended without a usable answer. One kind per recovery strategy. */
export type AgentFailure =
  | { kind: "rate_limited"; reason: string; retryAt?: Date; raw?: unknown }
  | { kind: "budget_exceeded"; reason: string; raw?: unknown }
  | { kind: "schema_invalid"; reason: string; error?: ZodError; raw?: unknown }
  | { kind: "max_turns"; reason: string; raw?: unknown }
  | { kind: "refusal"; reason: string; raw?: unknown }
  | { kind: "auth_misconfigured"; reason: string; hint?: string; raw?: unknown }
  | { kind: "runtime_error"; reason: string; raw?: unknown }
  | { kind: "aborted"; reason: string }
  | { kind: "inactivity_timeout"; reason: string; timeoutMs: number };

export type AgentFailureKind = AgentFailure["kind"];

/** What the first `system/init` message told us about the session we actually got. */
export interface AgentInit {
  apiKeySource: string | undefined;
  model: string | undefined;
  tools: string[];
  permissionMode: string | undefined;
  claudeCodeVersion: string | undefined;
}

/**
 * Client-side estimates. The SDK prices from a bundled table, so treat these as
 * a budget signal and never as a billing statement.
 */
export interface AgentUsage {
  totalCostUsd: number;
  modelUsage: Record<string, ModelUsage>;
  /** Cache writes by TTL from the result's raw `usage`, which is not broken out per model; absent when the harness gave no split. */
  cacheCreation?: { ephemeral5m: number; ephemeral1h: number };
  turns: number;
  durationMs: number;
}

export interface AgentRunConfig<T = string> {
  /** Defaults to `claude-code` (the SDK). `claude-print` spawns `claude -p` and needs no `CLAUDE_CODE_OAUTH_TOKEN`. */
  harness?: AgentRunHarness;
  prompt: string;
  /** Absolute paths to PNG or JPEG files, sent before the prompt in this order. Only the `claude-print` harness accepts them. */
  images?: readonly string[];
  cwd: string;
  /** Required: the SDK's own default is unlimited. Must be positive. */
  maxTurns: number;
  /** Required: the SDK's own default is unlimited. Must be positive. */
  maxBudgetUsd: number;
  model?: string;
  /** Passed as `claude --effort`; omitted keeps the CLI default. Only the `claude-print` harness accepts it. */
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  /** Turns on the SDK's `json_schema` output format, which retries on its own until the answer validates. */
  outputSchema?: ZodType<T>;
  /** The built-in tool set; `[]` runs with no tools at all. Omitted keeps the SDK default. */
  tools?: string[];
  allowedTools?: string[];
  disallowedTools?: string[];
  /** Replaces the SDK's default Claude Code system prompt. */
  systemPrompt?: string;
  /** Defaults to `dontAsk`: nothing is pre-approved, so nothing runs unprompted. */
  permissionMode?: PermissionMode;
  resumeSessionId?: string;
  agents?: Record<string, AgentDefinition>;
  mcpServers?: Record<string, McpServerConfig>;
  hooks?: Partial<Record<HookEvent, HookCallbackMatcher[]>>;
  signal?: AbortSignal;
  /** Ends the run when no message arrives for this long. Defaults to 600_000. */
  inactivityTimeoutMs?: number;
  /**
   * Fails the call when its fresh, cache-read and cache-creation input tokens, over all turns, exceed this or were not
   * reported. Checked after the call, so the spend has happened. Only the `claude-print` harness accepts it.
   */
  maxInputTokens?: number;
  /** Keeps `ANTHROPIC_API_KEY` in the child env and bills the API account. */
  allowApiKeyBilling?: boolean;
  /** Defaults to `[]`: nothing is read off the filesystem unless asked for. */
  settingSources?: SettingSource[];
  onMessage?: (message: SDKMessage) => void;
}

export type AgentRunResult<T = string> =
  | { ok: true; output: T; sessionId: string; usage: AgentUsage; init: AgentInit }
  | { ok: false; failure: AgentFailure; sessionId?: string; usage?: AgentUsage };
