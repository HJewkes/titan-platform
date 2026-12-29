import { afterEach, describe, expect, it } from "vitest";
import { answeredWhileParked, closeDeploys, ctxOf, HEAD_B, landPrompt } from "../test-support/diverged-sweep.js";
import { REPO } from "../test-support/land.js";
import { landGateHead } from "./approval-carry.js";
import { restartDivergedRuns } from "./diverged-sweep.js";
import { WIDENED_GATE } from "./g10-owner-gate.js";

afterEach(closeDeploys);

describe("an approve-merge answer land never asked for (TP-7057)", () => {
  it.each([
    ["the widened gate, whose approve only lifts a hold", WIDENED_GATE],
    ["a gate under a table land does not know", "Policy some-new-table/row: "],
  ])("never merges a parked run, after the seat releases the hold: %s", async (_case, policy) => {
    const prompt = `Merge PR #1 in ${REPO} at head ${HEAD_B}? CI is green. ${policy}only you can lift the hold`;
    const answered = await answeredWhileParked({ decision: "merge", headSha: HEAD_B }, prompt);
    const store = answered.next.routes.shepherd!.store.get();
    store.hold(answered.runId, "g10-adversary: policy touch", "rev");
    store.release(answered.runId, { actor: "seat", headSha: HEAD_B });

    const sweep = await restartDivergedRuns(ctxOf(answered.next));

    expect(sweep.merged).toEqual([]);
    expect(answered.next.fake.merges).toEqual([]);
    expect(sweep.restarted.map(({ runId }) => runId)).toEqual([answered.runId]);
  });

  it.each(["authority", "factory-default", "shepherd-merge-guard", "shepherd-release", "shepherd-seat"])("still reads land's own question under %s", (table) => {
    expect(landGateHead("approve-merge", landPrompt(HEAD_B, "main", table))).toBe(HEAD_B);
  });

  it.each(["shepherd-route", "shepherd-hold-release", "shepherd-dead-end"])("reads no merge question under %s", (table) => {
    expect(landGateHead("approve-merge", landPrompt(HEAD_B, "main", table))).toBeUndefined();
  });
});
