import { z } from "zod";
import { CHECK_ROLES } from "./check.js";
import { count, fraction, nonempty, objectFor, sha256, timestamp, usd } from "./common.js";
import type { SpecParseMode } from "./common.js";
import { resolvedChampions } from "./trial.js";

export const SCORECARD_SCHEMA_VERSION = "titan.scorecard/v1";

function envFingerprint(mode: SpecParseMode) {
  return objectFor(mode)({
    claudeCodeVersion: nonempty.optional(),
    harness: z.record(nonempty, nonempty),
    os: nonempty,
    priceTable: nonempty,
  });
}

function intervals(mode: SpecParseMode) {
  const object = objectFor(mode);
  const rate = object({ successes: count, n: count, rate: fraction, lower: fraction, upper: fraction, confidence: fraction });
  const meanCI = object({ mean: z.number(), lower: z.number(), upper: z.number(), n: count, confidence: fraction });
  return { rate, meanCI };
}

/** How one check settled over the scored trials; an errored check was never decided, so it is not a failure count. */
function checkRow(mode: SpecParseMode) {
  return objectFor(mode)({ role: z.enum(CHECK_ROLES), critical: z.boolean(), passed: count, failed: count, errored: count });
}

function perCaseRow(mode: SpecParseMode) {
  return objectFor(mode)({
    case: sha256,
    trials: count,
    passed: count,
    errored: count,
    infraErrored: count,
    /** Cost of the scored trials; null when one of them did not record it. */
    costUsd: usd.nullable(),
  });
}

export function scorecardSchema(mode: SpecParseMode) {
  const object = objectFor(mode);
  const { rate, meanCI } = intervals(mode);
  return object({
    schema: z.literal(SCORECARD_SCHEMA_VERSION),
    keys: object({
      unit: sha256,
      variant: sha256,
      champions: resolvedChampions.optional(),
      suite: sha256,
      judges: sha256,
      env: envFingerprint(mode),
    }),
    n: object({ cases: count, trials: count, errored: count, infraErrored: count }),
    success: rate,
    passAllK: rate,
    /** Kept apart by family and never summed: a unit's objective ranks scorecards, not a blended number. */
    checks: object({ metric: z.record(nonempty, checkRow(mode)), deterministic: z.record(nonempty, checkRow(mode)) }),
    criteria: z.record(nonempty, meanCI),
    metrics: z.record(nonempty, object({ median: z.number(), p90: z.number(), n: count })),
    costPerSuccess: usd.nullable(),
    overhead: object({ judgeUsd: usd, simOwnerUsd: usd }),
    perCase: z.array(perCaseRow(mode)),
    controls: object({ planted: count, caught: count }),
    snapshot: object({ builtAt: timestamp, split: nonempty, window: nonempty.optional() }),
  });
}
