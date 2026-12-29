import { z } from "zod";
import type { RecheckFlagKind } from "./recheck.js";
import { AUDIENCES, DOORS, ITEM_KINDS, ownerItemSchema } from "./schema.js";

export const BY_REC_SOURCES = ["gate", "round", "deposit"] as const;
/** What an asker may say a question is about. Listing a topic here does not make it one that can auto-resolve. */
export const BY_REC_TOPICS = ["design", "wording", "content", "planning", "security", "authority", "publish", "money", "ops", "other"] as const;
const OWNER_FLAGS = ["conflict", "reasked", "related-answer"] as const satisfies readonly RecheckFlagKind[];

const trimmed = z.string().trim().min(1);
const folded = z.string().trim().toLowerCase().min(1);

/** `Date.parse` accepts junk such as "0" (2000-01-01), so only a strict ISO date-time with an offset is an instant. */
const instant = z.iso.datetime({ offset: true }).transform((value) => Date.parse(value)).pipe(z.number());

/** `D01` and `d1` name the row `D1`; without one spelling, a rule written for `D1` would miss them. */
const decisionRow = z.string().trim().regex(/^D0*\d{1,3}$/i, "a D-row such as D1").transform((row) => `D${Number(row.slice(1))}`);

/** Git resolves `./x` to `x`, so those segments go; a path that could leave the repo or alias another file has no canonical form. */
function canonicalPath(raw: string): string | undefined {
  const path = raw.trim();
  if (path.startsWith("/") || path.includes("\\")) return undefined;
  const segments = path.split("/").filter((segment) => segment !== "" && segment !== ".");
  return segments.length === 0 || segments.includes("..") ? undefined : segments.join("/");
}

const repoPath = z.string().transform((raw, context) => {
  const path = canonicalPath(raw);
  if (path !== undefined) return path;
  context.addIssue({ code: "custom", message: "a repo path with no `..`, no backslash and no leading /" });
  return z.NEVER;
});

const authoritySchema = z
  .strictObject({
    table: folded,
    family: z.string().trim().toUpperCase().regex(/^[A-Z]{2,4}$/, "an authority family such as SPN"),
    ruleId: z.string().trim().toUpperCase().min(1),
    resolvers: z.array(trimmed),
  })
  .refine((row) => row.ruleId.startsWith(`${row.family}-`), "a ruleId in its own family");

export const byRecRecommendationSchema = z.strictObject({
  answer: trimmed,
  by: trimmed,
  rationale: z.string().nullable(),
  confidence: z.number().min(0).max(1).nullable(),
});

/**
 * Everything the by-rec policy reads about one owner question, in one spelling. Every fact is required and "none" is
 * stated as `null`, `[]` or `false`, so a fact its builder forgot is malformed instead of reading as harmless. Parsing
 * only admits the facts: it says nothing about whether the question may resolve.
 */
export const byRecFactsSchema = z.strictObject({
  source: z.enum(BY_REC_SOURCES),
  id: trimmed,
  initiative: trimmed,
  openedAt: instant,
  /** The start of the owner's observed silence; null when none has been observed. */
  silentSince: instant.nullable(),
  closed: z.boolean(),
  expired: z.boolean(),
  kind: folded.pipe(z.enum(ITEM_KINDS)),
  door: z.enum(DOORS),
  irreversible: z.boolean(),
  onSilence: ownerItemSchema.shape.onSilence.unwrap().nullable(),
  /** The asker's own statement of what the question touches; null when the asker made none. */
  declaration: z.strictObject({ topic: z.enum(BY_REC_TOPICS), spend: z.boolean(), guarded: z.boolean() }).nullable(),
  recommendation: byRecRecommendationSchema,
  options: z.array(trimmed).min(1).refine((ids) => new Set(ids).size === ids.length, "unique option ids"),
  default: trimmed.nullable(),
  decisionClass: decisionRow.nullable(),
  authority: authoritySchema.nullable(),
  holdClasses: z.array(folded),
  ownerAtHead: z.array(folded),
  /** How earlier owner answers bear on this question, from `recheck`. */
  ownerFlags: z.array(z.enum(OWNER_FLAGS)),
  keys: z.array(trimmed),
  paths: z.array(repoPath),
  headRef: z.string().trim().transform((ref) => ref.replace(/^refs\/heads\//, "")).pipe(trimmed).nullable(),
  category: folded.nullable(),
  op: trimmed.nullable(),
  audience: z.enum(AUDIENCES),
  humanOnly: z.boolean(),
  personal: z.boolean(),
  changeRequested: z.boolean(),
  /** The recommendation is hidden from the owner until they answer. */
  blind: z.boolean(),
  ship: z.boolean(),
  planApproval: z.boolean(),
  /** Every string the owner is shown. */
  text: z.array(z.string()),
});

export type ByRecFacts = z.output<typeof byRecFactsSchema>;
export type ByRecFactsInput = z.input<typeof byRecFactsSchema>;
