import type { HarnessRunFailure } from "./harness-contracts.js";

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function timeoutFailure(wallTimeMs: number): HarnessRunFailure {
  return { kind: "wall_time_exceeded", reason: "Codex execution exceeded its wall deadline", wallTimeMs };
}

export function abortFailure(signal: AbortSignal | undefined): HarnessRunFailure {
  return { kind: "aborted", reason: String(signal?.reason ?? "aborted by caller") };
}
