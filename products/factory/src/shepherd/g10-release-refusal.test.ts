import { fakeGitHub, fakeSha, githubPort } from "@titan-design/github";
import { openDatabase, runMigrations } from "@titan-design/store-sqlite";
import { partialFake } from "@titan-design/test-kit";
import type { RoutedStepInput } from "@titan-design/workflow";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { fakeLocator } from "../test-support/fakes.js";
import type { ReadReview } from "./authority-finding.js";
import { shepherdEventMigration } from "./events.js";
import { AUTHORITY_WIDENED, TWO_MERGE_RULE, g10ReleaseRoutes } from "./g10-release.js";
import { OWNER_GATE_POLICY } from "./policy.js";
import { holdSlotsMigration } from "./store-migrations.js";
import { ShepherdStore, holdReviewerMigration, holdSatisfiedMigration, lineageMigration, shepherdMigration, sliceMigration } from "./store.js";

const REPO = "octo/demo";
const HEAD = fakeSha("head-1");
const MOVED = fakeSha("head-2");
const HOLD = "g10-adversary: policy touch";
const WHY = "The sweep lifts a freeze nobody asked about, so I mark this widened.";
const REVIEW = `I read the diff.\n\n${WHY}\n\nAuthority: widened\n\nVerdict: MERGE`;

const adversary = (said: { value?: string; authority?: string; head?: string }) => {
  const reviewer = { agentId: "agent-s-adversary", sessionId: "s-adversary" };
  const verdict = { value: said.value ?? "MERGE", head: said.head ?? HEAD, reviewer, locator: fakeLocator({ source: { conversation: { nativeId: "s-adversary" } } }) };
  return { verdict, profile: "fable-reviewer", ...(said.authority !== undefined && { authority: said.authority }) };
};

/** A run held for the adversary at `HEAD`, asked once to release under `twoMergeRelease: on`. */
async function askedOnce(asked: object, readReview: ReadReview = async () => REVIEW) {
  const db = openDatabase(":memory:");
  runMigrations(db, [shepherdMigration(4), lineageMigration(5), sliceMigration(8), holdReviewerMigration(9), holdSatisfiedMigration(11), shepherdEventMigration(16), holdSlotsMigration(19)]);
  const store = new ShepherdStore(db);
  const fake = fakeGitHub({ repo: REPO });
  const { number: pr } = fake.addPr({ headSha: HEAD });
  fake.prFiles.set(pr, [{ path: "src/policy.ts", status: "modified" }]);
  store.register({ repo: REPO, pr, runId: "run-1", task: "demo/1", implementer: "impl-a", policy: OWNER_GATE_POLICY });
  store.hold("run-1", HOLD, undefined, { actor: "shepherd" });
  const deps = Object.assign(partialFake<Parameters<typeof g10ReleaseRoutes>[0]>(), { port: githubPort(fake.wire), store: { get: () => store }, now: () => 0 });
  const route = g10ReleaseRoutes(deps, "on", readReview)[0]!;
  const input = { runId: "run-1", repo: REPO, pr, head: HEAD, rule: TWO_MERGE_RULE, checks: { head: HEAD, green: true }, ...asked };
  const result = await route.runner.run(partialFake<RoutedStepInput>({ prompt: JSON.stringify(input), signal: new AbortController().signal }));
  if (!result.ok) throw new Error(result.error);
  const { result: done } = z.object({ result: z.looseObject({ released: z.boolean() }) }).parse(JSON.parse(result.output));
  return { done, held: store.byRun("run-1")?.held };
}

describe("a refused g10-adversary release (TP-7057)", () => {
  it("records why a widened MERGE is refused, the hold the owner would lift, and what the adversary says widens", async () => {
    const { done, held } = await askedOnce({ adversary: adversary({ authority: "widened" }) });

    expect(done).toMatchObject({ released: false, refused: AUTHORITY_WIDENED, holdReason: HOLD, reviewedHead: HEAD, finding: WHY });
    expect(held).toBe(true);
  });

  it("still refuses a widened MERGE when its transcript cannot be read, naming no finding", async () => {
    const { done } = await askedOnce({ adversary: adversary({ authority: "widened" }) }, async () => Promise.reject(new Error("ENOENT")));

    expect(done).toMatchObject({ released: false, refused: AUTHORITY_WIDENED });
    expect(done).not.toHaveProperty("finding");
  });

  it.each<[string, object, string]>([
    ["checks are not green", { adversary: adversary({ authority: "widened" }), checks: { head: HEAD, green: false } }, "checks-not-green"],
    ["the MERGE was written at another head", { adversary: adversary({ authority: "widened", head: MOVED }) }, "merge-at-another-head"],
    ["the adversary said FIX_FIRST", { adversary: adversary({ value: "FIX_FIRST", authority: "unchanged" }) }, "no-adversary-merge"],
    ["the MERGE has no Authority line", { adversary: adversary({}) }, "authority-missing"],
  ])("names the refusal when %s, and never as one the owner is asked about", async (_case, asked, refused) => {
    const { done, held } = await askedOnce(asked);

    expect(done).toMatchObject({ released: false, refused });
    expect(held).toBe(true);
  });
});
