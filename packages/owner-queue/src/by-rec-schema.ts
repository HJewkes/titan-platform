import { z } from "zod";
import { BY_REC_SOURCES, byRecFactsSchema, byRecRecommendationSchema } from "./by-rec-facts.js";
import { BY_REC_RESOLVER } from "./schema.js";

const MIN_WAIT_HOURS = 24;

const timestamp = z.iso.datetime({ offset: true });
const note = z.string().trim().min(1).max(500);

const EXCLUSION_FIELDS = ["source", "id", "class", "hold", "category", "by", "path", "authority"] as const;

const facts = byRecFactsSchema.shape;

/** Each field is spelled by the schema of the fact it is matched against, so the two cannot drift apart. */
const exclusionValues: Record<(typeof EXCLUSION_FIELDS)[number], z.ZodType<string>> = {
  source: facts.source,
  id: facts.id,
  class: facts.decisionClass.unwrap(),
  hold: facts.holdClasses.element,
  category: facts.category.unwrap(),
  by: byRecRecommendationSchema.shape.by,
  path: facts.paths.element,
  authority: facts.authority.unwrap().shape.ruleId,
};

/** `hold`, `path` and `authority` exclude by prefix, the rest by exact value. */
const exclusionSchema = z
  .strictObject({
    field: z.enum(EXCLUSION_FIELDS),
    value: z.string().trim().min(1).max(200),
    note: note.optional(),
  })
  // A `check`, not a `transform`, so the published type stays the plain object.
  .check((payload) => {
    const { field, value } = payload.value;
    const spelled = exclusionValues[field].safeParse(value);
    if (spelled.success) {
      payload.value.value = spelled.data;
      return;
    }
    const message = `this ${field} exclusion can never match: ${spelled.error.issues[0]?.message}`;
    payload.issues.push({ code: "custom", input: value, path: ["value"], message });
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
