import { readFileSync } from "node:fs";
import { overrideWritingGatePolicy, parseWritingGatePolicy, WRITING_GATE_FILE, type WritingGatePolicy } from "@titan-design/prose";
import { afterAll, beforeAll } from "vitest";

/** The prose package's shipped `writing-gate.json`, parsed fresh so a test may edit its copy. */
export const shippedGatePolicy = (): WritingGatePolicy => parseWritingGatePolicy(readFileSync(WRITING_GATE_FILE, "utf8"));

/** The shipped policy with every gate and hallmark row report-only: the rows still print, and none fails. */
function reportOnlyGatePolicy(): WritingGatePolicy {
  const policy = shippedGatePolicy();
  for (const rows of [policy.gate, policy.hallmarks]) for (const row of Object.values(rows)) row.severity = "report-only";
  return policy;
}

/**
 * Runs the calling file with every writing gate row report-only, so its tests of the calibrated rows (TP-4662) are not
 * moved by the gate (TP-5721). The explainer project shares one module graph per worker, so the override is undone.
 */
export function useReportOnlyGate(): void {
  beforeAll(() => overrideWritingGatePolicy(reportOnlyGatePolicy()));
  afterAll(() => overrideWritingGatePolicy(undefined));
}
