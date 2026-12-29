import { z } from "zod";
import { BY_REC_SOURCES, byRecRecommendationSchema } from "./by-rec-facts.js";

const MIN_WAIT_HOURS = 24;

/** Who an auto-by-rec resolution is attributed to: never the owner, never a coordinator delegate. */
export const BY_REC_RESOLVER = Object.freeze({ class: "automation", id: "auto-by-rec" } as const);

const timestamp = z.iso.datetime({ offset: true });
const note = z.string().trim().min(1).max(500);

/** `hold`, `path` and `authority` exclude by prefix, the rest by exact value. */
const exclusionSchema = z.strictObject({
  field: z.enum(["source", "id", "class", "hold", "category", "by", "path", "authority"]),
  value: z.string().trim().min(1).max(200),
  note: note.optional(),
});

/**
 * The owner's policy file. It can turn the sweeps off, lengthen the wait, set a confidence floor and add exclusions.
 * Strict, so a file that tries to allow something fails to parse instead of being ignored. No mode answers anything:
 * `shadow` only logs.
 */
export const byRecPolicySchema = z.strictObject({
  schema: z.literal("titan/auto-by-rec-policy@1"),
  mode: z.enum(["off", "shadow"]).default("shadow"),
  afterHours: z.number().int().min(MIN_WAIT_HOURS).max(720).default(MIN_WAIT_HOURS),
  minConfidence: z.number().min(0).max(1).optional(),
  exclude: z.array(exclusionSchema).max(200).default([]),
});

/** One auto-by-rec decision as logged: the facts read, what shadow mode would have done and why. */
export const byRecRowSchema = z.strictObject({
  schema: z.literal("titan/auto-by-rec@1"),
  subject: z.strictObject({ source: z.enum(BY_REC_SOURCES), id: z.string().min(1), summary: note.optional() }),
  recommendation: byRecRecommendationSchema,
  openedAt: timestamp,
  resolvedAt: timestamp,
  facts: z.record(z.string(), z.json()),
  mode: z.literal("shadow"),
  result: z.enum(["would-resolve", "skipped"]),
  reason: note.optional(),
  resolver: z.strictObject({ class: z.literal(BY_REC_RESOLVER.class), id: z.literal(BY_REC_RESOLVER.id) }),
});

export type ByRecPolicy = z.output<typeof byRecPolicySchema>;
export type ByRecRow = z.output<typeof byRecRowSchema>;
