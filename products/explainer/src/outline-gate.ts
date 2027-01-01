interface GateSpine {
  sentence: string;
  blocks: readonly { seconds: number }[];
}

interface GateProfile {
  runtime: { minS: number; maxS: number };
}

export const CONTRASTIVE_TURNS = ["but", "yet", "however"] as const;
export const CONSEQUENTIAL_TURNS = ["so", "therefore", "which means"] as const;

const wholeWord = (words: readonly string[]) => new RegExp(`\\b(${words.join("|")})\\b`, "i");
const CONTRASTIVE = wholeWord(CONTRASTIVE_TURNS);
const CONSEQUENTIAL = wholeWord(CONSEQUENTIAL_TURNS);

/** The $0 outline-gate checks: the blocks' seconds fill the profile's runtime band, and the sentence turns twice (ABT). */
export function outlineIssues(spine: GateSpine, profile: GateProfile): string[] {
  const issues: string[] = [];
  const total = spine.blocks.reduce((sum, block) => sum + block.seconds, 0);
  const { minS, maxS } = profile.runtime;
  if (total < minS || total > maxS) issues.push(`blocks total ${total} s, outside the runtime band ${minS}-${maxS} s`);
  if (!CONTRASTIVE.test(spine.sentence)) issues.push(`sentence lacks a contrastive turn (${CONTRASTIVE_TURNS.join(", ")})`);
  if (!CONSEQUENTIAL.test(spine.sentence)) issues.push(`sentence lacks a consequential turn (${CONSEQUENTIAL_TURNS.join(", ")})`);
  return issues;
}
