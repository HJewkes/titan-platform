import type { BlockedPattern } from "./store.js";
import { contentKey, jaccard, ruleSense } from "./text.js";
import type { Bullet } from "./types.js";

/** Jaccard similarity at which two rules count as the same rule reworded. */
export const NEAR_DUP_THRESHOLD = 0.85;

/**
 * Whether two rules say the same thing: equal text, or near-equal wording with the same sense. A near-match that
 * adds or drops a prohibition or a `with`/`without`/`unless`/`before`/`after` can mean the opposite, so it is not a restatement.
 */
export function restates(content: string, existing: string, threshold: number = NEAR_DUP_THRESHOLD): boolean {
  if (contentKey(content) === contentKey(existing)) return true;
  return ruleSense(content) === ruleSense(existing) && jaccard(content, existing) >= threshold;
}

/** The bullet a rule restates, if any. Equal text wins over an earlier near-match. */
export function findRestated(bullets: readonly Bullet[], content: string, threshold: number = NEAR_DUP_THRESHOLD): Bullet | undefined {
  const key = contentKey(content);
  return bullets.find((b) => contentKey(b.content) === key) ?? bullets.find((b) => restates(content, b.content, threshold));
}

/** Whether a rule repeats a blocked pattern. Sense is ignored, so a reworded veto still blocks. */
export function matchesBlockedPattern(patterns: readonly BlockedPattern[], content: string, threshold: number = NEAR_DUP_THRESHOLD): boolean {
  const key = contentKey(content);
  return patterns.some((b) => contentKey(b.pattern) === key || jaccard(b.pattern, content) >= threshold);
}
