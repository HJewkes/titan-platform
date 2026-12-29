import type { ReviewerAgent } from "@titan-design/review-panel";

/**
 * One closure row of an attestations file, the shape of the closure check's own: the PR claims `step`'s behaviour is unchanged at
 * import closure `closure`. It names its PR by number, or by head branch when written before the PR was opened (TP-6970).
 */
interface ClosureAttestation {
  step: string;
  closure: string;
  pr?: number;
  branch?: string;
}

/** One row of an `attestations/<step>-<delta12>.json` file: the claim names the PR's own change to the step's closure, which a move of main leaves as it was (TP-5732). */
interface DeltaAttestation {
  step: string;
  delta: string;
}

export type Attestation = ClosureAttestation | DeltaAttestation;

/** The hash a row claims its step at, which a reviewer's token names by its first 12 hex. */
export const claimedHash = (row: Attestation): string => ("delta" in row ? row.delta : row.closure);

/** A step and the first 12 hex of the closure or delta a reviewer's `Attests:` line names. */
interface AttestToken {
  step: string;
  closure12: string;
}

/** A reviewer's MERGE at a head, with the tokens of its `Attests:` line; an undefined reviewer is one the roster cannot name. */
export interface AttestingVerdict {
  reviewer: ReviewerAgent | undefined;
  attests: readonly string[];
  head: string;
}

export interface JudgeInput {
  claimed: readonly Attestation[];
  /** The head the merge is decided at; a verdict at any other head meets nothing. */
  head: string;
  correctness: AttestingVerdict & { carried: boolean };
  adversary?: AttestingVerdict;
  adversaryRequired: boolean;
  /** True only for an agent that wrote none of the run's code, by the run's authors and the roster's lineage. */
  independent: (agent: ReviewerAgent) => boolean;
  /** True only when the roster proves the two reviewers are separate conversations. */
  separate: (a: ReviewerAgent, b: ReviewerAgent) => boolean;
}

/** `adversary-missing` is no adversary MERGE at all; `adversary-declined` is its MERGE at the head with no token for the step (TP-5902). */
type UnmetReason = "no-meeter" | "meeter-is-author" | "adversary-missing" | "adversary-declined" | "adversary-same-lineage" | "closure-mismatch" | "carried";

interface Met {
  step: string;
  /** The claimed hash: a closure, or a delta for a delta row. */
  closure: string;
  meeters: ReviewerAgent[];
}

interface Unmet {
  step: string;
  closure: string;
  why: UnmetReason;
}

const TOKEN = /^(?<step>[a-z0-9-]+)@(?<closure12>[0-9a-f]{12})$/;

/** Well-formed tokens only, the first per step; a malformed token names nothing. */
function parseAttestTokens(tokens: readonly string[]): AttestToken[] {
  const parsed: AttestToken[] = [];
  for (const token of tokens) {
    const { step, closure12 } = TOKEN.exec(token.trim())?.groups ?? {};
    if (step !== undefined && closure12 !== undefined && !parsed.some((seen) => seen.step === step)) parsed.push({ step, closure12 });
  }
  return parsed;
}

function sameRow(a: Attestation, b: Attestation): boolean {
  if (a.step !== b.step) return false;
  if ("delta" in a || "delta" in b) return "delta" in a && "delta" in b && a.delta === b.delta;
  return a.closure === b.closure && a.pr === b.pr && a.branch === b.branch;
}

/** The head rows with no identical row at base: a row carried over unchanged was attested before and is not claimed again. */
export function claimedRows(base: readonly Attestation[], head: readonly Attestation[]): Attestation[] {
  return head.filter((row) => !base.some((old) => sameRow(old, row)));
}

/** Why one verdict does not meet `row`, or undefined when it does. */
function verdictShortfall(row: Attestation, verdict: AttestingVerdict, input: JudgeInput): UnmetReason | undefined {
  if (verdict.head !== input.head) return "carried";
  const token = parseAttestTokens(verdict.attests).find((named) => named.step === row.step);
  if (token === undefined) return "no-meeter";
  if (!claimedHash(row).startsWith(token.closure12)) return "closure-mismatch";
  if (verdict.reviewer === undefined || !input.independent(verdict.reviewer)) return "meeter-is-author";
  return undefined;
}

/** The adversary's own shortfall, read only where the class has one. */
function adversaryShortfall(row: Attestation, input: JudgeInput): UnmetReason | undefined {
  const { adversary, correctness } = input;
  if (adversary === undefined) return "adversary-missing";
  const shortfall = verdictShortfall(row, adversary, input);
  if (shortfall === "no-meeter") return "adversary-declined";
  if (shortfall !== undefined) return shortfall;
  if (!correctness.reviewer || !adversary.reviewer || !input.separate(correctness.reviewer, adversary.reviewer)) return "adversary-same-lineage";
  return undefined;
}

/**
 * Each claimed row is met by an independent reviewer's MERGE at this exact head whose `Attests:` line names the row's
 * step and closure or delta, and, where the class has an adversary, by the adversary's line too from a separate conversation.
 * The implementer and every fixer fail `independent`, so they never meet a row. A carried verdict meets nothing in M1b.
 */
export function judgeAttestations(input: JudgeInput): { met: Met[]; unmet: Unmet[] } {
  const met: Met[] = [];
  const unmet: Unmet[] = [];
  for (const row of input.claimed) {
    const why = input.correctness.carried ? "carried" : (verdictShortfall(row, input.correctness, input) ?? (input.adversaryRequired ? adversaryShortfall(row, input) : undefined));
    if (why !== undefined) unmet.push({ step: row.step, closure: claimedHash(row), why });
    if (why !== undefined) continue;
    const meeters = [input.correctness.reviewer, input.adversaryRequired ? input.adversary?.reviewer : undefined];
    met.push({ step: row.step, closure: claimedHash(row), meeters: meeters.filter((agent) => agent !== undefined) });
  }
  return { met, unmet };
}
