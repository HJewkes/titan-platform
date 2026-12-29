import type { ReviewerAgent } from "@titan-design/review-panel";
import { describe, expect, it } from "vitest";
import { claimedRows, judgeAttestations, type Attestation } from "./attest.js";

const HASH = `b1b2b3b4b5b6${"0".repeat(52)}`;
const HEAD = "head-sha-1";
const reviewer: ReviewerAgent = { name: "rev-1", agentId: "agent-rev-1", sessionId: "session-rev-1", presence: "live", spawnedBy: "human", predecessor: null };
const delta: Attestation = { step: "ci-wait", delta: HASH };

const judge = (token: string) =>
  judgeAttestations({
    claimed: [delta],
    head: HEAD,
    correctness: { reviewer, attests: [token], head: HEAD, carried: false },
    adversaryRequired: false,
    independent: () => true,
    separate: () => true,
  });

describe("delta attestation rows (TP-5732)", () => {
  it("a token naming another delta reads closure-mismatch", () => {
    expect(judge("ci-wait@b1b2b3b4ffff")).toEqual({ met: [], unmet: [{ step: "ci-wait", closure: HASH, why: "closure-mismatch" }] });
  });

  it("a delta row the base holds is not claimed again, and a new delta for its step is", () => {
    const other: Attestation = { step: "ci-wait", delta: "f".repeat(64) };

    expect(claimedRows([delta], [{ ...delta }])).toEqual([]);
    expect(claimedRows([other], [delta])).toEqual([delta]);
  });

  it("a closure row and a delta row never stand for each other, though their hashes match", () => {
    const closure: Attestation = { step: "ci-wait", closure: HASH, pr: 7 };

    expect(claimedRows([closure], [delta])).toEqual([delta]);
    expect(claimedRows([delta], [closure])).toEqual([closure]);
  });
});
