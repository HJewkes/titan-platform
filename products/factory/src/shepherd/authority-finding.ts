import { readSessionSourceText, type SourceTextLocator } from "@titan-design/session-read";
import { oneLine } from "../gate-brief.js";

/** Room for the reviewer's reason on the gate's one-line question; the locator still names the whole review. */
const MAX_FINDING = 900;

/** The verdict's own lines, which repeat the word and explain nothing. */
const VERDICT_LINE = /^(?:Authority|Probes|Verdict|PR|Head|CI-policy|Attests):/;

/**
 * The paragraphs of an adversary's review that say what widens, for the owner to read; undefined when none does. Display only:
 * no release is ever judged on this text.
 */
export function authorityFinding(review: string): string | undefined {
  const paragraphs = review.split(/\n\s*\n/).map((text) => text.split("\n").filter((line) => !VERDICT_LINE.test(line.trim())).join("\n").trim());
  const said = paragraphs.filter((text) => /\bwiden/i.test(text));
  return said.length > 0 ? oneLine(said.join(" "), MAX_FINDING) : undefined;
}

export type ReadReview = (locator: SourceTextLocator) => Promise<string | null>;

/** The finding behind a recorded verdict; a transcript that is gone or unreadable gives none, and never fails the step. */
async function readAuthorityFinding(locator: SourceTextLocator, read: ReadReview = readSessionSourceText): Promise<string | undefined> {
  const review = await read(locator).catch(() => null);
  return review === null ? undefined : authorityFinding(review);
}

/** What the owner's gate needs of a widened verdict; recorded with the refusal, so a replay asks the same question. */
export async function widenedAsk(holdReason: string | null, verdict: { head: string; locator: SourceTextLocator }, readReview?: ReadReview) {
  const finding = await readAuthorityFinding(verdict.locator, readReview);
  return { holdReason: holdReason ?? undefined, reviewedHead: verdict.head, ...(finding !== undefined && { finding }) };
}
