import { foldUsage, type UsageMeasurement } from "@titan-design/agent-protocol";
import type { StepUsage } from "./types.js";

export function addUsage(total: StepUsage | undefined, next: StepUsage | undefined): StepUsage | undefined {
  if (!next) return total;
  if (!total) return next;
  const tokens = (a?: number, b?: number) => (a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0));
  const inputTokens = tokens(total.inputTokens, next.inputTokens);
  const outputTokens = tokens(total.outputTokens, next.outputTokens);
  const cacheReadTokens = tokens(total.cacheReadTokens, next.cacheReadTokens);
  const cacheWrite5mTokens = tokens(total.cacheWrite5mTokens, next.cacheWrite5mTokens);
  const cacheWrite1hTokens = tokens(total.cacheWrite1hTokens, next.cacheWrite1hTokens);
  const model = total.model !== undefined && total.model === next.model ? total.model : undefined;
  const peaks = [total.peakContextTokens, next.peakContextTokens].filter((peak) => peak !== undefined);
  return {
    costUsd: total.costUsd + next.costUsd,
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheWrite5mTokens === undefined ? {} : { cacheWrite5mTokens }),
    ...(cacheWrite1hTokens === undefined ? {} : { cacheWrite1hTokens }),
    ...(model === undefined ? {} : { model }),
    ...(peaks.length === 0 ? {} : { peakContextTokens: Math.max(...peaks) }),
    ...(total.costUnknown || next.costUnknown ? { costUnknown: true as const } : {}),
  };
}

function measurementUsage({ tokens, cost }: UsageMeasurement): StepUsage {
  const { input, output, cachedInput, cacheWriteInput } = tokens;
  // A measurement's input includes cache traffic; StepUsage.inputTokens is uncached only.
  const uncached = input === null ? null : Math.max(0, input - (cachedInput ?? 0) - (cacheWriteInput ?? 0));
  return {
    costUsd: cost?.usd ?? 0,
    ...(uncached === null ? {} : { inputTokens: uncached }),
    ...(output === null ? {} : { outputTokens: output }),
    ...(cachedInput === null ? {} : { cacheReadTokens: cachedInput }),
    // The measurement has no 5m/1h split, so the whole write counts as 5m.
    ...(cacheWriteInput === null ? {} : { cacheWrite5mTokens: cacheWriteInput }),
    ...(cost === null ? { costUnknown: true as const } : {}),
  };
}

/** Sums a harness's measurements; an unpriced measurement adds its tokens and marks the sum `costUnknown`. */
export function usageFromMeasurements(measurements: readonly UsageMeasurement[]): StepUsage | undefined {
  return foldUsage(measurements).measurements.reduce<StepUsage | undefined>(
    (total, measurement) => addUsage(total, measurementUsage(measurement)),
    undefined,
  );
}
