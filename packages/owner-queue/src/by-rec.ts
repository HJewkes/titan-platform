/**
 * Whether the owner's silence may settle a question by its recommendation. Pure and fail-closed: the only way to
 * `eligible` is through the facts schema, the owner's policy file and every allow rule. It answers nothing itself.
 */
import { BY_REC_ALLOW } from "./by-rec-allow.js";
import { byRecFactsSchema, type ByRecFacts } from "./by-rec-facts.js";
import { byRecPolicySchema, type ByRecPolicy } from "./by-rec-schema.js";

const HOUR_MS = 3_600_000;
const FACTS = byRecFactsSchema.keyof().options;

type Fact = keyof ByRecFacts;
type Exclusion = ByRecPolicy["exclude"][number];

/** `malformed:facts` covers a subject that is not a record and one with a fact the schema does not know. */
export type ByRecRefusal =
  | `malformed:${"policy" | "facts" | Fact}`
  | `excluded:${Exclusion["field"]}`
  | `not-allowed:${Fact}`
  | "mode-off" | "below-confidence" | "bad-now" | "too-early";

export type ByRecDecision = { eligible: true; answer: string } | { eligible: false; reason: ByRecRefusal };

const refused = (reason: ByRecRefusal): ByRecDecision => ({ eligible: false, reason });

const EXCLUDABLE: Record<Exclusion["field"], { values: (facts: ByRecFacts) => readonly (string | null | undefined)[]; prefix: boolean }> = {
  source: { values: (facts) => [facts.source], prefix: false },
  id: { values: (facts) => [facts.id], prefix: false },
  class: { values: (facts) => [facts.decisionClass], prefix: false },
  hold: { values: (facts) => facts.holdClasses, prefix: true },
  category: { values: (facts) => [facts.category], prefix: false },
  by: { values: (facts) => [facts.recommendation.by], prefix: false },
  path: { values: (facts) => facts.paths, prefix: true },
  authority: { values: (facts) => [facts.authority?.ruleId], prefix: true },
};

function excludes({ field, value }: Exclusion, facts: ByRecFacts): boolean {
  const { values, prefix } = EXCLUDABLE[field];
  const wanted = value.toLowerCase();
  return values(facts).some((each) => {
    const actual = each?.toLowerCase();
    return prefix ? actual?.startsWith(wanted) : actual === wanted;
  });
}

const allows = <F extends Fact>(fact: F, facts: ByRecFacts): boolean => BY_REC_ALLOW[fact](facts[fact], facts);

function belowConfidence({ minConfidence }: ByRecPolicy, { recommendation }: ByRecFacts): boolean {
  return minConfidence !== undefined && (recommendation.confidence === null || recommendation.confidence < minConfidence);
}

/** The longer of the policy's wait and the question's own, counted from no earlier than the question was opened. */
function clockRefusal(facts: ByRecFacts, now: Date, policy: ByRecPolicy): "bad-now" | "too-early" | undefined {
  const { onSilence, openedAt, silentSince } = facts;
  if (!Number.isFinite(now.getTime())) return "bad-now";
  if (silentSince === null) return "too-early";
  const ownHours = onSilence?.action === "apply-default" ? onSilence.afterHours : 0;
  const waited = now.getTime() - Math.max(openedAt, silentSince);
  return waited >= Math.max(policy.afterHours, ownHours) * HOUR_MS ? undefined : "too-early";
}

/** `raw` is the question's facts and `rawPolicy` the owner's policy file, both untrusted; a refusal names the first reason found. */
export function byRecDecision(raw: unknown, now: Date, rawPolicy: unknown): ByRecDecision {
  const policy = byRecPolicySchema.safeParse(rawPolicy);
  if (!policy.success) return refused("malformed:policy");
  if (policy.data.mode !== "shadow") return refused("mode-off");

  const parsed = byRecFactsSchema.safeParse(raw);
  if (!parsed.success) return refused(`malformed:${FACTS.find((fact) => fact === parsed.error.issues[0]?.path[0]) ?? "facts"}`);
  const facts = parsed.data;

  const exclusion = policy.data.exclude.find((each) => excludes(each, facts));
  if (exclusion !== undefined) return refused(`excluded:${exclusion.field}`);
  const disallowed = FACTS.find((fact) => !allows(fact, facts));
  if (disallowed !== undefined) return refused(`not-allowed:${disallowed}`);
  if (belowConfidence(policy.data, facts)) return refused("below-confidence");

  const early = clockRefusal(facts, now, policy.data);
  return early === undefined ? { eligible: true, answer: facts.recommendation.answer } : refused(early);
}
