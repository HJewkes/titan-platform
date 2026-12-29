import { z } from "zod";
import { ownerOpSchema } from "./op.js";

export const SOURCE_SYSTEMS = ["agent-chat", "hitl", "morning", "active-work", "round", "plan", "deposit"] as const;
export const ITEM_KINDS = ["decide", "approve", "do", "review", "know"] as const;
export const DOORS = ["one-way", "two-way"] as const;
export const LENSES = ["blocking-agent", "blocking-merge", "stuck", "planning", "fyi"] as const;
export const ROUTE_TARGETS = ["owner-now", "owner-queue", "decider"] as const;
export const AUDIENCES = ["owner", "operator"] as const;
export const ITEM_STATUSES = ["open", "answered", "decided", "expired", "gone-elsewhere", "withdrawn"] as const;
export const ON_SILENCE_ACTIONS = ["wait", "apply-default", "expire"] as const;
/** What an asker may say a question is about. Listing a topic here does not make it one that can auto-resolve. */
export const BY_REC_TOPICS = ["design", "wording", "content", "planning", "security", "authority", "publish", "money", "ops", "other"] as const;

const timestamp = z.iso.datetime({ offset: true });
const oneLine = z.string().min(1).max(280).regex(/^[^\n]*$/, "one line");
/** The evidenceRef convention: an https URL, an absolute path, or a `$ <command>` to re-run. */
const shownRef = z.string().regex(/^(https:\/\/\S+|\/[^\n]*|\$ [^\n]+)$/, "an https URL, an absolute path or `$ <command>`");

const commitSha = z.string().regex(/^[0-9a-f]{40}$/, "a 40-hex commit id");
/** A code anchor such as `head/src/a.ts#L10-L20`, resolved against the item's `pins`. */
const anchorsSchema = z.array(z.string().min(1).max(500).regex(/^(head|base|diff)\//, "an anchor: head/, base/ or diff/<path>#L<n>")).min(1).max(8);
const pinsSchema = z.strictObject({ repo: z.string().min(1), head: commitSha, base: commitSha.optional() });

const onSilenceSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("wait") }),
  z.strictObject({ action: z.enum(["apply-default", "expire"]), afterHours: z.number().int().min(1).max(720) }),
]);

/**
 * What the asker says answering the question touches. All three are stated, so a forgotten one is refused instead of
 * reading as harmless. It lives here, not beside the by-rec facts, because those are built from this module.
 */
export const byRecDeclarationSchema = z.strictObject({
  topic: z.enum(BY_REC_TOPICS),
  /** Some answer spends money. */
  spend: z.boolean(),
  /** Some answer changes a guard: a permission, a gate, a hook or a CI policy. */
  guarded: z.boolean(),
});

export const sourceRefSchema = z.object({
  system: z.enum(SOURCE_SYSTEMS),
  ref: z.string().min(1),
});

const optionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
  /** What picking this option sets in motion, so the owner sees the cost before choosing. */
  consequence: oneLine.optional(),
  anchors: anchorsSchema.optional(),
});

/**
 * A cite the queue can check: `quote` must appear in one transcript line of `session`, named by
 * `event` as `<byteOffset>:<byteLength>`. A deposit carrying one is refused unless the quote matches.
 */
export const locatorCiteSchema = z.strictObject({
  session: z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "a session id: letters, digits, _ and -"),
  event: z.string().regex(/^\d{1,15}:[1-9]\d{0,8}$/, "an event: <byteOffset>:<byteLength> of one transcript line"),
  quote: z.string().max(2000),
});

const recommendationSchema = z.object({
  optionId: z.string().min(1),
  by: z.string().min(1),
  confidence: z.number().min(0).max(1).optional(),
  rationale: z.string().optional(),
  /** Legacy free text, or a locator cite checked against its transcript at deposit. */
  cite: z.union([z.string(), locatorCiteSchema]).optional(),
  hidden: z.boolean().optional(),
});

const answerSchema = z.object({
  optionId: z.string().min(1).optional(),
  /** A pick-many answer's offered options, in the order picked. */
  optionIds: z.array(z.string().min(1)).min(1).optional(),
  text: z.string().optional(),
  /** The owner asked for changes rather than choosing; an open change request blocks a ship. */
  changeRequested: z.literal(true).optional(),
  variantComments: z.array(z.object({ key: z.string().min(1), comment: z.string().min(1) })).min(1).optional(),
  by: z.object({ class: z.string().min(1), id: z.string().min(1), channel: z.string().min(1) }),
  at: timestamp,
  covers: z.number().int().positive().optional(),
});

export const STEP_OUTCOMES = ["done", "skipped"] as const;
/**
 * The `by.class` of an answer an item's own asker wrote, as when a sitting's last step closes it. It closes that one
 * item only: the asker is self-declared, so the answer never settles or flags another item (`recheck`).
 */
export const ASKER_ANSWER_CLASS = "asker";
/** Who an auto-by-rec resolution is attributed to: never the owner, never a coordinator delegate. */
export const BY_REC_RESOLVER = Object.freeze({ class: "automation", id: "auto-by-rec" } as const);
const OWN_ITEM_ONLY_CLASSES: ReadonlySet<string> = new Set([ASKER_ANSWER_CLASS, BY_REC_RESOLVER.class]);

/** True for an asker's or an automation's answer. It closes its own item, and never settles, flags or replaces another's. */
export function closesOwnItemOnly(answer: Pick<OwnerAnswer, "by">): boolean {
  return OWN_ITEM_ONLY_CLASSES.has(answer.by.class);
}

export const MAX_SITTING_STEPS = 20;

/** One owner step in a sitting: the command to paste, an optional typed op the console can tap, and how to tell it worked. */
export const sittingStepSchema = z.strictObject({
  title: oneLine,
  command: z.string().min(1).max(4000),
  op: ownerOpSchema.optional(),
  verify: oneLine.optional(),
});

/** A step as the inbox reads it: the deposit's step plus the outcome its asker recorded, if any. */
const itemStepSchema = sittingStepSchema.extend({ outcome: z.enum(STEP_OUTCOMES).optional() });

export const blockerSchema = z.strictObject({
  since: timestamp,
  /** The lane, task or PR that cannot move. */
  blocks: oneLine,
});

export const ownerItemSchema = z.object({
  id: z.string().min(1),
  sources: z.array(sourceRefSchema).min(1),
  kind: z.enum(ITEM_KINDS),
  door: z.enum(DOORS),
  /** The decision-routing table row (D-row) this decision belongs to. */
  class: z.string().regex(/^D\d{1,3}$/).optional(),
  /** What cannot be undone once answered; a one-way card needs it. */
  irreversible: oneLine.optional(),
  shown: z.array(shownRef).min(1).max(8).optional(),
  /** The option id taken when nobody answers and onSilence says apply-default. */
  default: z.string().min(1).optional(),
  onSilence: onSilenceSchema.optional(),
  /** The asker's by-recommendation declaration; absent means the question waits for the owner. */
  byRec: byRecDeclarationSchema.optional(),
  category: z.string().min(1).optional(),
  summary: z.string().min(1).max(280).regex(/^[^\n]*$/, "summary is one line"),
  context: z.string(),
  options: z.array(optionSchema).min(2).max(8).optional(),
  recommended: recommendationSchema.optional(),
  command: z.string().min(1).optional(),
  /** The typed owner action this item proposes; the console acts on it, never on `command`. */
  op: ownerOpSchema.optional(),
  /** A sitting: ordered owner steps filed as one item, which closes once every step is done or skipped. */
  steps: z.array(itemStepSchema).min(1).max(MAX_SITTING_STEPS).optional(),
  evidenceRef: z.string().min(1).optional(),
  anchors: anchorsSchema.optional(),
  /** The commits every anchor on the item and its options resolves against. */
  pins: pinsSchema.optional(),
  keys: z.array(z.string().min(1)),
  asker: z.string().optional(),
  seat: z.string().optional(),
  initiative: z.string().optional(),
  personal: z.boolean(),
  lens: z.enum(LENSES),
  stuckKind: z.string().optional(),
  unblocks: z.array(z.string().min(1)),
  /** The asker's one line on what the answer unblocks right now; a deposit without it is planning, not blocking. */
  unblocksNow: z.string().trim().min(1).max(200).regex(/^[^\n]*$/, "one line").optional(),
  /** Set when the asker is hard-blocked; `since` may predate the deposit, because a raiser often files hours in. */
  blocker: blockerSchema.optional(),
  /** Which reader the item is for; absent means the owner. Selects a view, grants no authority. */
  audience: z.enum(AUDIENCES).optional(),
  route: z.object({ target: z.enum(ROUTE_TARGETS), reason: z.string(), shadow: z.boolean() }).optional(),
  authority: z.object({ table: z.string(), ruleId: z.string(), resolvers: z.array(z.string()) }).optional(),
  openedAt: timestamp,
  expiresAt: timestamp.optional(),
  status: z.enum(ITEM_STATUSES),
  answer: answerSchema.optional(),
  /** How many open alarm deposits from one source this item stands for, itself included; set only by `collapseRepeats`. */
  repeats: z.number().int().min(2).optional(),
  lint: z.array(z.string()).optional(),
});

export type Blocker = z.infer<typeof blockerSchema>;
export type SourceRef = z.infer<typeof sourceRefSchema>;
export type OwnerItem = z.infer<typeof ownerItemSchema>;
export type OwnerAnswer = z.infer<typeof answerSchema>;
export type LocatorCite = z.infer<typeof locatorCiteSchema>;
export type ItemStatus = (typeof ITEM_STATUSES)[number];
export type Audience = (typeof AUDIENCES)[number];
export type OnSilence = z.infer<typeof onSilenceSchema>;
export type SittingStep = z.infer<typeof itemStepSchema>;
export type StepOutcome = (typeof STEP_OUTCOMES)[number];
