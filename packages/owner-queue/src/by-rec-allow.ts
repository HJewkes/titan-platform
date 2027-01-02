import type { ByRecFacts } from "./by-rec-facts.js";
import { relationKind } from "./keys.js";

/** Whether one parsed fact is in its allow set. The other facts are passed for the few sets that depend on them. */
type AllowRule<Fact extends keyof ByRecFacts> = (value: ByRecFacts[Fact], facts: ByRecFacts) => boolean;

function oneOf<const Allowed>(...allowed: readonly Allowed[]): (value: unknown) => boolean {
  const set: ReadonlySet<unknown> = new Set(allowed);
  return (value) => set.has(value);
}

const none = oneOf(null);
const no = oneOf(false);
const empty = (values: readonly unknown[]): boolean => values.length === 0;
const stated = (value: string): boolean => value !== "";

const allowedTopic = oneOf("design", "wording", "content", "planning");
/** Listed here, not read from `RELATION_KEY_KINDS`, so a new relation kind waits for the owner until someone adds it. */
const allowedKeyKind = oneOf("ask", "component", "token", "topic");

/** A slash of either kind, or a dot that does not end a sentence: `a/b`, `name.ext`, `.dotfile`, any link. */
const PATH_SHAPED = /[/\\]|\.(?![\s.,;:!?)\]}"'’”*]|$)/u;

/** Bounded by letters only, so `40USD` and `40-dollar` match as `40 USD` does. */
const MONEY =
  /\p{Sc}|(?<!\p{L})(?:dollars?|cents?|euros?|pounds?|sterling|yen|yuan|rupees?|francs?|usd|eur|gbp|jpy|cny|inr|cad|aud|chf|spen[dt]|spending|budgets?|invoices?|subscriptions?|billing|pay|paid|payments?)(?!\p{L})/iu;

/** No path and no money named. It only backs up the asker's declaration: slang, or a currency not listed above, passes. */
function plain(text: string): boolean {
  const folded = text.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "");
  return !PATH_SHAPED.test(folded) && !MONEY.test(folded);
}

/**
 * What each fact must be for a question to resolve by its recommendation. The type demands a rule for every fact, so a
 * new one cannot be allowed by omission. Widening a set lets automation answer more, so it is the owner's decision.
 */
export const BY_REC_ALLOW: { readonly [Fact in keyof ByRecFacts]: AllowRule<Fact> } = {
  source: oneOf("round", "deposit"),
  id: stated,
  initiative: stated,
  openedAt: Number.isFinite,
  silentSince: Number.isFinite,
  closed: no,
  expired: no,
  kind: oneOf("decide", "approve"),
  door: oneOf("two-way"),
  irreversible: no,
  onSilence: (value, facts) => value === null || (value.action === "apply-default" && facts.default !== null),
  declaration: (value) => value !== null && allowedTopic(value.topic) && no(value.spend) && no(value.guarded),
  recommendation: (value, facts) => facts.options.includes(value.answer) && (value.rationale === null || plain(value.rationale)),
  options: (ids) => ids.length > 0 && ids.every(plain),
  default: (value, facts) => value === null || value === facts.recommendation.answer,
  decisionClass: none,
  authority: none,
  holdClasses: empty,
  ownerAtHead: empty,
  ownerFlags: empty,
  keys: (keys) => keys.every((key) => allowedKeyKind(relationKind(key))),
  paths: empty,
  headRef: none,
  category: none,
  op: none,
  audience: oneOf("owner"),
  humanOnly: no,
  personal: no,
  changeRequested: no,
  blind: no,
  ship: no,
  planApproval: no,
  text: (strings) => strings.every(plain),
};
